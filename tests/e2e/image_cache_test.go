//go:build e2e

package e2e

import "testing"

// TestImageCache checks Lagoon's image caching: a redeploy must reuse the cached image
// rather than rebuilding it.
func TestImageCache(t *testing.T) {
	// Load settings and derive project, branch and route.
	cfg := LoadConfig()
	api := NewClient(cfg)
	project := cfg.ProjectName("image-cache")
	branch := "image-cache"
	url := cfg.RouteURL("node", project, branch)

	// Create the project and its git repo.
	repo := InitRepo(t, cfg, "image-cache.git")
	api.AddProject(t, project, ProjectOpts{GitURL: repo.URL()})

	// First deploy builds the image fresh, so the placeholder text is served.
	repo.AddFilesAndPush(t, "image-cache", branch)
	api.DeployBranch(t, project, branch, "")
	Request{URL: url}.ContentContains(t, "TO BE REPLACED")

	// Second deploy should use the cache, which replaces the placeholder text.
	api.DeployBranch(t, project, branch, "")
	Request{URL: url}.ContentContains(t, "REPLACED BY CACHE")

	// Delete the environment and confirm the site disappears.
	api.DeleteEnvironment(t, project, branch)
	Request{URL: url}.ReturnCode(t, cfg.DeletedStatusCode)
}
