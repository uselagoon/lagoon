//go:build e2e

package e2e

import (
	"fmt"
	"testing"
	"time"
)

// Eventually retries fn until it returns nil, or fails the test after attempts*delay.
// Defaults mirror the ansible "retries: 90, delay: 20" used for URL checks.
func Eventually(t *testing.T, desc string, attempts int, delay time.Duration, fn func() error) {
	t.Helper()
	var err error
	for i := 0; i < attempts; i++ {
		if err = fn(); err == nil {
			t.Logf("ok: %s", desc)
			return
		}
		if i < attempts-1 {
			time.Sleep(delay)
		}
	}
	t.Fatalf("%s: gave up after %d attempts: %v", desc, attempts, err)
}

func errf(format string, args ...any) error { return fmt.Errorf(format, args...) }

func itoa(i int) string { return fmt.Sprint(i) }
