//go:build e2e

package e2e

import "testing"

// TestPython deploys the python sample branch, redeploys specific shas, and deletes it.
func TestPython(t *testing.T) {
	// Run the shared branch deploy suite for the python fixture.
	deployBranchSuiteD(t, "python", "python", "python")
}
