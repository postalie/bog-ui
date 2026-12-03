// Package locale provides internationalization (i18n) support for the 3x-ui web panel,
// including translation loading, localization, and middleware for web and bot interfaces.
package locale

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/mhsanaei/3x-ui/v3/internal/logger"

	"github.com/gin-gonic/gin"
	"github.com/nicksnyder/go-i18n/v2/i18n"
	"golang.org/x/text/language"
)

// Each is published whole: InitLocalizer runs again (Telegram bot start) while requests read them.
var (
	i18nCatalog  atomic.Pointer[catalog]
	localizerWeb atomic.Pointer[i18n.Localizer]
	localizerBot atomic.Pointer[i18n.Localizer]
)

var defaultTag = language.MustParse("en-US")

// catalog parses a language the first time it is asked for: all 14 locales held ~12 MB of
// message templates, while a panel answers in one or two of them.
type catalog struct {
	src     fs.FS
	tags    []language.Tag
	paths   map[language.Tag]string
	matcher language.Matcher

	mu      sync.Mutex
	bundles map[language.Tag]*i18n.Bundle
}

func newCatalog(src fs.FS) (*catalog, error) {
	entries, err := fs.ReadDir(src, "translation")
	if err != nil {
		return nil, err
	}
	c := &catalog{src: src, paths: make(map[language.Tag]string), bundles: make(map[language.Tag]*i18n.Bundle)}
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".json") {
			continue
		}
		tag, err := language.Parse(strings.TrimSuffix(name, ".json"))
		if err != nil {
			continue
		}
		c.paths[tag] = path.Join("translation", name)
		// The default leads the list: the matcher falls back to the first supported tag.
		if tag == defaultTag {
			c.tags = append([]language.Tag{tag}, c.tags...)
		} else {
			c.tags = append(c.tags, tag)
		}
	}
	if _, ok := c.paths[defaultTag]; !ok {
		return nil, errors.New("translation: no en-US messages")
	}
	c.matcher = language.NewMatcher(c.tags)
	// Parsing the default now surfaces a broken file at start, not on the first request.
	if _, err := c.bundle(defaultTag); err != nil {
		return nil, err
	}
	return c, nil
}

// bundle holds en-US, which fills keys a translation lacks, plus tag itself.
func (c *catalog) bundle(tag language.Tag) (*i18n.Bundle, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if bundle := c.bundles[tag]; bundle != nil {
		return bundle, nil
	}
	bundle := i18n.NewBundle(defaultTag)
	bundle.RegisterUnmarshalFunc("json", json.Unmarshal)
	files := []language.Tag{defaultTag}
	if tag != defaultTag {
		files = append(files, tag)
	}
	for _, t := range files {
		data, err := fs.ReadFile(c.src, c.paths[t])
		if err != nil {
			return nil, err
		}
		if _, err := bundle.ParseMessageFileBytes(data, c.paths[t]); err != nil {
			return nil, err
		}
	}
	c.bundles[tag] = bundle
	return bundle, nil
}

// match picks the best translation for a cookie or Accept-Language value.
func (c *catalog) match(lang string) language.Tag {
	prefs, _, err := language.ParseAcceptLanguage(lang)
	if err != nil || len(prefs) == 0 {
		return defaultTag
	}
	_, index, confidence := c.matcher.Match(prefs...)
	if confidence == language.No {
		return defaultTag
	}
	return c.tags[index]
}

func (c *catalog) localizer(lang string) *i18n.Localizer {
	tag := c.match(lang)
	bundle, err := c.bundle(tag)
	if err != nil {
		logger.Warning("i18n: load ", tag, ": ", err)
		tag = defaultTag
		bundle, _ = c.bundle(defaultTag)
	}
	return i18n.NewLocalizer(bundle, tag.String())
}

// I18nType represents the type of interface for internationalization.
type I18nType string

const (
	Bot I18nType = "bot" // Bot interface type
	Web I18nType = "web" // Web interface type
)

// SettingService interface defines methods for accessing locale settings.
type SettingService interface {
	GetTgLang() (string, error)
}

// InitLocalizer initializes the internationalization system with embedded translation files.
func InitLocalizer(i18nFS fs.FS, settingService SettingService) error {
	c, err := newCatalog(i18nFS)
	if err != nil {
		return err
	}
	i18nCatalog.Store(c)

	// setup bot locale
	if err := initTGBotLocalizer(settingService); err != nil {
		return err
	}

	return nil
}

// createTemplateData creates a template data map from parameters with optional separator.
func createTemplateData(params []string, separator ...string) map[string]any {
	sep := "=="
	if len(separator) > 0 {
		sep = separator[0]
	}

	templateData := make(map[string]any)
	for _, param := range params {
		parts := strings.SplitN(param, sep, 2)
		templateData[parts[0]] = parts[1]
	}

	return templateData
}

// I18n retrieves a localized message for the given key and type.
// It supports both bot and web contexts, with optional template parameters.
// Returns the localized message or an empty string if localization fails.
func I18n(i18nType I18nType, key string, params ...string) string {
	var localizer *i18n.Localizer

	switch i18nType {
	case "bot":
		localizer = localizerBot.Load()
	case "web":
		localizer = localizerWeb.Load()
	default:
		logger.Errorf("Invalid type for I18n: %s", i18nType)
		return ""
	}

	templateData := createTemplateData(params)

	if localizer == nil {
		// Fallback to key if localizer not ready; prevents nil panic on pages like sub
		return key
	}

	msg, err := localizer.Localize(&i18n.LocalizeConfig{
		MessageID:    key,
		TemplateData: templateData,
	})
	if err != nil {
		logger.Errorf("Failed to localize message: %v", err)
		return ""
	}

	return msg
}

// LocalizerFor returns a new Localizer for the given language tag.
func LocalizerFor(lang string) *i18n.Localizer {
	c := i18nCatalog.Load()
	if c == nil {
		return nil
	}
	return c.localizer(lang)
}

// I18nForLang retrieves a localized message for a specific language tag with optional params.
func I18nForLang(lang string, key string, params ...string) string {
	loc := LocalizerFor(lang)
	if loc == nil {
		return key
	}
	templateData := createTemplateData(params)
	msg, err := loc.Localize(&i18n.LocalizeConfig{
		MessageID:    key,
		TemplateData: templateData,
	})
	if err != nil {
		return key
	}
	return msg
}

// initTGBotLocalizer initializes the bot localizer with the configured language.
func initTGBotLocalizer(settingService SettingService) error {
	botLang, err := settingService.GetTgLang()
	if err != nil {
		return err
	}

	localizerBot.Store(i18nCatalog.Load().localizer(botLang))
	return nil
}

// LocalizerMiddleware returns a Gin middleware that sets up localization for web requests.
// It determines the user's language from cookies or Accept-Language header,
// creates a localizer instance, and stores it in the Gin context for use in handlers.
// Also provides the I18n function in the context for template rendering.
func LocalizerMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		cat := i18nCatalog.Load()
		if cat == nil {
			// The sub server can run without InitLocalizer; read the files from disk then.
			loaded, err := newCatalog(os.DirFS("internal/web"))
			if err != nil {
				logger.Warning("i18n lazy load failed:", err)
				c.Next()
				return
			}
			if !i18nCatalog.CompareAndSwap(nil, loaded) {
				loaded = i18nCatalog.Load()
			}
			cat = loaded
		}
		var lang string

		if cookie, err := c.Request.Cookie("lang"); err == nil {
			lang = cookie.Value
		} else {
			lang = c.GetHeader("Accept-Language")
		}

		localizer := cat.localizer(lang)
		localizerWeb.Store(localizer)

		c.Set("localizer", localizer)
		c.Set("I18n", I18n)
		c.Next()
	}
}

// SwapBotLocalizer installs l as the bot localizer and returns the previous one.
func SwapBotLocalizer(l *i18n.Localizer) *i18n.Localizer {
	return localizerBot.Swap(l)
}
