import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { EditorView, basicSetup } from 'codemirror';
import { Compartment, EditorState } from '@codemirror/state';
import { StreamLanguage } from '@codemirror/language';
import { linter, lintGutter, type Diagnostic } from '@codemirror/lint';
import { autocompletion, type CompletionContext } from '@codemirror/autocomplete';
import { keymap } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';

import { useTheme } from '@/hooks/useTheme';
import { codeEditorTheme } from '@/components/form/JsonEditor';
import { MATCHER_PREFIXES, matcherIssue, parseMatchers } from './squadMatchers';

interface MatcherEditorProps {
  value: string;
  onChange: (next: string) => void;
  autoFocus?: boolean;
}

const PREFIX_PATTERN = new RegExp(`^(${MATCHER_PREFIXES.map((p) => p.slice(0, -1)).join('|')}):`);

const matcherLanguage = StreamLanguage.define({
  name: 'xray-matchers',
  token(stream) {
    if (stream.sol() && (stream.match('#') || stream.match('//'))) {
      stream.skipToEnd();
      return 'comment';
    }
    if (stream.match(PREFIX_PATTERN)) return 'keyword';
    if (stream.match(/^[^\s,]+/)) return 'string';
    stream.next();
    return null;
  },
});

function prefixCompletions(context: CompletionContext) {
  const word = context.matchBefore(/^\s*[a-z]*/);
  if (!word || (word.from === word.to && !context.explicit)) return null;
  return {
    from: word.from + (word.text.length - word.text.trimStart().length),
    options: MATCHER_PREFIXES.map((prefix) => ({ label: prefix, type: 'keyword' })),
    validFor: /^[a-z]*$/,
  };
}

// One matcher per line, like a list in a config file; a paste is split into lines at once.
export default function MatcherEditor({ value, onChange, autoFocus = false }: MatcherEditorProps) {
  const { t } = useTranslation();
  const { isDark, isUltra } = useTheme();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeRef = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const issueTextRef = useRef(t);

  useEffect(() => {
    onChangeRef.current = onChange;
    issueTextRef.current = t;
  }, [onChange, t]);

  useEffect(() => {
    if (!hostRef.current) return;
    const lint = linter((view) => {
      const diagnostics: Diagnostic[] = [];
      for (let n = 1; n <= view.state.doc.lines; n++) {
        const line = view.state.doc.line(n);
        for (const matcher of parseMatchers(line.text)) {
          const issue = matcherIssue(matcher);
          if (!issue) continue;
          diagnostics.push({
            from: line.from,
            to: line.to,
            severity: 'error',
            message: issueTextRef.current(`bog.routing.issue.${issue}`),
          });
        }
      }
      return diagnostics;
    });
    const view = new EditorView({
      parent: hostRef.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          basicSetup,
          EditorView.contentAttributes.of({ 'aria-label': t('bog.routing.domains') }),
          keymap.of([indentWithTab]),
          matcherLanguage,
          autocompletion({ override: [prefixCompletions] }),
          lint,
          lintGutter(),
          themeRef.current.of(codeEditorTheme(isDark, isUltra)),
          EditorView.domEventHandlers({
            paste(event, editor) {
              const text = event.clipboardData?.getData('text/plain') ?? '';
              const matchers = parseMatchers(text);
              if (matchers.length === 0) return false;
              event.preventDefault();
              const { from, to } = editor.state.selection.main;
              const before = editor.state.doc.lineAt(from);
              const lead =
                from > before.from && before.text.slice(0, from - before.from).trim() ? '\n' : '';
              const insert = lead + matchers.join('\n') + '\n';
              editor.dispatch({
                changes: { from, to, insert },
                selection: { anchor: from + insert.length },
                scrollIntoView: true,
              });
              return true;
            },
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
          }),
          EditorView.theme({
            '&': { height: '100%' },
            '.cm-scroller': {
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
              fontSize: '13px',
              minHeight: '320px',
            },
          }),
        ],
      }),
    });
    viewRef.current = view;
    if (autoFocus) {
      view.focus();
      view.dispatch({ selection: { anchor: view.state.doc.length } });
    }
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // The editor owns its text after mount; value only seeds it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeRef.current.reconfigure(codeEditorTheme(isDark, isUltra)),
    });
  }, [isDark, isUltra]);

  return <div ref={hostRef} className="squad-code-host" />;
}
