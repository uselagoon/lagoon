//go:build e2e

package e2e

import "testing"

// TestFeaturesVariables checks how Lagoon API variables (project scoped, build and runtime
// scopes) and .env files reach the running site.
func TestFeaturesVariables(t *testing.T) {
	cfg := LoadConfig()
	api := NewClient(cfg)

	// Confirm the ssh-obtained API token works.
	checkAPITokenB(t, cfg, api)

	// API variables: scope decides whether a value is visible at build time, runtime or both.
	sectionB(t, "lagoon-api-variables", func(t *testing.T) {
		project := cfg.ProjectName("features-api-variables")
		branch := "lagoon-api-variables"
		url := cfg.RouteURL("node", project, branch)
		// Create the project first, then register the environment and variables before deploying.
		repo := InitRepo(t, cfg, "features-variables.git")
		api.AddProject(t, project, ProjectOpts{GitURL: repo.URL()})

		// Variable scopes: GLOBAL is available at build and runtime, BUILD only at build, RUNTIME only at runtime.
		addEnvironmentB(t, api, "lagoon-api-variables", project, "PRODUCTION")
		addProjectVariableB(t, api, project, "LAGOON_API_VARIABLE_PROJECT", "4A65DC68F2", "GLOBAL")
		addProjectVariableB(t, api, project, "LAGOON_API_VARIABLE_OVERRIDE", "74B3E42B54", "GLOBAL")
		addProjectVariableB(t, api, project, "LAGOON_API_VARIABLE_BUILD", "AEF177FCF4", "BUILD")
		addProjectVariableB(t, api, project, "LAGOON_API_VARIABLE_RUNTIME", "90AEC657F8", "RUNTIME")

		// Push the branch and deploy it so the variables are picked up.
		repo = InitRepo(t, cfg, "features-variables.git")
		repo.AddFilesAndPush(t, "features", branch)
		deployNamespaceB(t, api, project, branch, Namespace(project, branch))
		// GLOBAL shows at build and runtime, BUILD only as build time, RUNTIME only at runtime.
		req := Request{URL: url}
		req.ContentContains(t, "LAGOON_API_VARIABLE_PROJECT_BUILDTIME=4A65DC68F2")
		req.ContentContains(t, "LAGOON_API_VARIABLE_PROJECT=4A65DC68F2")
		req.ContentContains(t, "LAGOON_API_VARIABLE_BUILD_BUILDTIME=AEF177FCF4")
		req.ContentContains(t, "LAGOON_API_VARIABLE_RUNTIME=90AEC657F8")
		// Scopes that should not leak must be absent.
		req.ContentAbsent(t, "LAGOON_API_VARIABLE_RUNTIME_BUILDTIME=90AEC657F8")
		req.ContentAbsent(t, "LAGOON_API_VARIABLE_BUILD=AEF177FCF4")
		deleteAndExpectGoneB(t, cfg, api, project, branch, url)
	})

	// Refresh the token in case the earlier section ran long.
	checkAPITokenB(t, cfg, api)

	// Variables defined in .env files are loaded, including branch specific ones.
	sectionB(t, "dot-env", func(t *testing.T) {
		project := cfg.ProjectName("features-dotenv-variables")
		repo := InitRepo(t, cfg, "features-variables.git")
		api.AddProject(t, project, ProjectOpts{GitURL: repo.URL()})

		// Run for a slashed and a plain branch name since .env branch files depend on the name.
		for _, branch := range []string{"slash/branch1", "branch1"} {
			url := cfg.RouteURL("node", project, branch)
			repo := InitRepo(t, cfg, "features-variables.git")
			repo.AddFilesAndPush(t, "features", branch)
			deployNamespaceB(t, api, project, branch, Namespace(project, branch))
			// Base, defaults and per-branch .env values must all be set.
			Request{URL: url}.ContentContains(t, "VARIABLE_SET_BY_DOTENV=true")
			Request{URL: url}.ContentContains(t, "VARIABLE_SET_BY_DOTENV_DEFAULTS=true")
			Request{URL: url}.ContentContains(t, "VARIABLE_SET_BY_DOTENV_BRANCH="+branch)
			deleteAndExpectGoneB(t, cfg, api, project, branch, url)
		}
	})
}
