//go:build e2e

package e2e

import "testing"

// TestNode deploys the node sample branch, redeploys specific shas, and deletes it.
func TestNode(t *testing.T) {
	// Run the shared branch deploy suite for the node fixture.
	deployBranchSuiteD(t, "node", "node", "node")
}
