package cmd

import (
	"testing"

	"github.com/apex/log"
	"github.com/spf13/viper"
)

func TestInitConfigLogLevel(t *testing.T) {
	t.Cleanup(func() {
		viper.Set("verbose", false)
		initConfig()
	})

	viper.Set("verbose", false)
	initConfig()
	logger, ok := log.Log.(*log.Logger)
	if !ok {
		t.Fatalf("expected *log.Logger, got %T", log.Log)
	}
	if logger.Level != log.InfoLevel {
		t.Fatalf("default log level = %v, want %v", logger.Level, log.InfoLevel)
	}

	viper.Set("verbose", true)
	initConfig()
	if logger.Level != log.DebugLevel {
		t.Fatalf("verbose log level = %v, want %v", logger.Level, log.DebugLevel)
	}
}
