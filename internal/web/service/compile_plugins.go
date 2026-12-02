package service

import (
	"context"
	"encoding/json"

	"github.com/mhsanaei/3x-ui/v3/internal/util/compileplugin"
	"github.com/mhsanaei/3x-ui/v3/internal/xray"
)

func (s *SettingService) GetCompilePlugins() (string, error) { return s.getString("compilePlugins") }

func applyServerCompilePlugins(config *xray.Config) error {
	settings := SettingService{}
	plugins, err := settings.GetCompilePlugins()
	if err != nil {
		return err
	}
	if plugins == "" || plugins == "[]" {
		return nil
	}
	raw, err := json.Marshal(config)
	if err != nil {
		return err
	}
	raw, err = compileplugin.Transform(context.Background(), raw, plugins, "server.compile")
	if err != nil {
		return err
	}
	var transformed xray.Config
	if err := json.Unmarshal(raw, &transformed); err != nil {
		return err
	}
	*config = transformed
	return nil
}
