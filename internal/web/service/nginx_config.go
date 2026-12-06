package service

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// nginxStatement is one directive of the loaded nginx configuration, located in its file.
type nginxStatement struct {
	File  string
	Words []string
	Start int
	End   int
	Block int
}

// nginxBlock is a `name ... { }` block; Context holds the names of the blocks around it.
type nginxBlock struct {
	Name    string
	File    string
	Start   int
	Context []string
}

// nginxConfig is nginx.conf with every file it includes, parsed in the context each include sits in.
type nginxConfig struct {
	Files      map[string][]byte
	Statements []nginxStatement
	Blocks     []nginxBlock
}

const nginxIncludeDepthLimit = 16

func loadNginxConfig(mainPath string) (*nginxConfig, error) {
	cfg := &nginxConfig{Files: map[string][]byte{}}
	if err := cfg.parseFile(mainPath, filepath.Dir(mainPath), nil, 0); err != nil {
		return nil, err
	}
	return cfg, nil
}

type nginxFrame struct {
	block int
	name  string
}

func (cfg *nginxConfig) context(stack []nginxFrame) []string {
	names := make([]string, len(stack))
	for i, frame := range stack {
		names[i] = frame.name
	}
	return names
}

func (cfg *nginxConfig) parseFile(path, prefix string, stack []nginxFrame, depth int) error {
	if depth > nginxIncludeDepthLimit {
		return fmt.Errorf("nginx includes nest deeper than %d levels at %s", nginxIncludeDepthLimit, path)
	}
	content, ok := cfg.Files[path]
	if !ok {
		var err error
		if content, err = os.ReadFile(path); err != nil {
			return err
		}
		cfg.Files[path] = content
	}
	text := string(content)
	baseDepth := len(stack)
	var words []string
	wordStart, statementStart := -1, -1
	var word strings.Builder
	flushWord := func() {
		if wordStart >= 0 {
			words = append(words, word.String())
			word.Reset()
			wordStart = -1
		}
	}
	currentBlock := func() int {
		if len(stack) == 0 {
			return -1
		}
		return stack[len(stack)-1].block
	}
	for i := 0; i < len(text); i++ {
		c := text[i]
		switch {
		case c == '#' && wordStart < 0:
			for i < len(text) && text[i] != '\n' {
				i++
			}
		case c == '"' || c == '\'':
			if statementStart < 0 {
				statementStart = i
			}
			if wordStart < 0 {
				wordStart = i
			}
			for i++; i < len(text) && text[i] != c; i++ {
				if text[i] == '\\' && i+1 < len(text) {
					i++
				}
				word.WriteByte(text[i])
			}
		case c == '{' && wordStart >= 0 && i > 0 && text[i-1] == '$':
			for ; i < len(text) && text[i] != '}'; i++ {
				word.WriteByte(text[i])
			}
			if i < len(text) {
				word.WriteByte('}')
			}
		case c == ' ' || c == '\t' || c == '\n' || c == '\r':
			flushWord()
		case c == ';':
			flushWord()
			if len(words) > 0 {
				statement := nginxStatement{File: path, Words: words, Start: statementStart, End: i + 1, Block: currentBlock()}
				cfg.Statements = append(cfg.Statements, statement)
				if words[0] == "include" && len(words) > 1 {
					if err := cfg.include(words[1], prefix, stack, depth); err != nil {
						return err
					}
				}
			}
			words, statementStart = nil, -1
		case c == '{':
			flushWord()
			name := ""
			if len(words) > 0 {
				name = words[0]
			}
			start := statementStart
			if start < 0 {
				start = i
			}
			cfg.Blocks = append(cfg.Blocks, nginxBlock{Name: name, File: path, Start: start, Context: cfg.context(stack)})
			stack = append(stack, nginxFrame{block: len(cfg.Blocks) - 1, name: name})
			words, statementStart = nil, -1
		case c == '}':
			flushWord()
			if len(stack) <= baseDepth {
				return fmt.Errorf("%s: unexpected \"}\"", path)
			}
			stack = stack[:len(stack)-1]
			words, statementStart = nil, -1
		default:
			if statementStart < 0 {
				statementStart = i
			}
			if wordStart < 0 {
				wordStart = i
			}
			word.WriteByte(c)
		}
	}
	if len(stack) != baseDepth {
		return fmt.Errorf("%s: unclosed block", path)
	}
	return nil
}

func (cfg *nginxConfig) include(pattern, prefix string, stack []nginxFrame, depth int) error {
	if !filepath.IsAbs(pattern) {
		pattern = filepath.Join(prefix, pattern)
	}
	matches, err := filepath.Glob(pattern)
	if err != nil {
		return fmt.Errorf("nginx include %s: %w", pattern, err)
	}
	slices.Sort(matches)
	for _, match := range matches {
		if info, err := os.Stat(match); err != nil || info.IsDir() {
			continue
		}
		if err := cfg.parseFile(match, prefix, slices.Clone(stack), depth+1); err != nil {
			return err
		}
	}
	return nil
}

// inStream reports whether block sits inside a stream {} block, where server means a TCP proxy.
func (block nginxBlock) inStream() bool {
	return slices.Contains(block.Context, "stream")
}

func (cfg *nginxConfig) blockStatements(block int) []nginxStatement {
	var result []nginxStatement
	for _, statement := range cfg.Statements {
		if statement.Block == block {
			result = append(result, statement)
		}
	}
	return result
}

// nginxEdit replaces File[Start:End] with Text.
type nginxEdit struct {
	Start int
	End   int
	Text  string
}

func applyNginxEdits(content []byte, edits []nginxEdit) []byte {
	sorted := slices.Clone(edits)
	slices.SortFunc(sorted, func(a, b nginxEdit) int { return b.Start - a.Start })
	result := string(content)
	for _, edit := range sorted {
		result = result[:edit.Start] + edit.Text + result[edit.End:]
	}
	return []byte(result)
}

// statementText is the statement's source on one line, for the comment that records an edit.
func (cfg *nginxConfig) statementText(statement nginxStatement) string {
	return strings.Join(strings.Fields(string(cfg.Files[statement.File][statement.Start:statement.End])), " ")
}

func (cfg *nginxConfig) hasDirective(statements []nginxStatement, name string) bool {
	return slices.ContainsFunc(statements, func(statement nginxStatement) bool { return statement.Words[0] == name })
}

// replaceStatement swaps a statement for lines at its indentation; whatever follows it on the same
// line moves to a new line, so a comment among lines never swallows other directives.
func (cfg *nginxConfig) replaceStatement(statement nginxStatement, lines []string) nginxEdit {
	content := string(cfg.Files[statement.File])
	lineStart := strings.LastIndexByte(content[:statement.Start], '\n') + 1
	indent := content[lineStart:statement.Start]
	if strings.TrimSpace(indent) != "" {
		indent = indent[:len(indent)-len(strings.TrimLeft(indent, " \t"))] + "    "
	}
	text := strings.Join(lines, "\n"+indent)
	rest := content[statement.End:]
	if lineEnd := strings.IndexByte(rest, '\n'); lineEnd >= 0 {
		rest = rest[:lineEnd]
	}
	end := statement.End
	if strings.TrimSpace(rest) != "" {
		text += "\n" + indent
		end += len(rest) - len(strings.TrimLeft(rest, " \t"))
	}
	return nginxEdit{Start: statement.Start, End: end, Text: text}
}
