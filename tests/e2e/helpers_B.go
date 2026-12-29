//go:build e2e

package e2e

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os/exec"
	"regexp"
	"strings"
	"testing"
	"time"
)

// sectionB runs fn as a subtest and aborts the whole test if it fails, so later sections do not run on a broken state.
func sectionB(t *testing.T, name string, fn func(t *testing.T)) {
	t.Helper()
	if !t.Run(name, fn) {
		t.FailNow()
	}
}

// apiGetB calls the API root with a bearer token and fails unless the body contains expected.
func apiGetB(t *testing.T, cfg Config, token, expected string) {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, cfg.APIBaseURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := (&http.Client{Timeout: 60 * time.Second}).Do(req)
	if err != nil {
		t.Fatalf("api request: %v", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if !regexp.MustCompile(regexp.QuoteMeta(expected)).Match(body) {
		t.Fatalf("api request to %s: body %q does not contain %q", cfg.APIBaseURL, body, expected)
	}
}

// checkAPITokenB gets a token from the ssh token service and verifies the API accepts it.
func checkAPITokenB(t *testing.T, cfg Config, api *Client) {
	t.Helper()
	token := api.SSHGrant(t, cfg.SSHTokenHost, cfg.SSHTokenPort)
	apiGetB(t, cfg, token, "success")
}

// checkAPITokenLegacyB uses the legacy ssh grant command to get a token and verifies the API accepts it.
func checkAPITokenLegacyB(t *testing.T, cfg Config) {
	t.Helper()
	// Run the grant command over ssh.
	out, err := exec.Command("ssh", "lagoon@"+cfg.SSHHost, "-p", cfg.SSHPort, "grant").Output()
	if err != nil {
		t.Fatalf("ssh grant: %v", err)
	}
	// Parse the JSON reply and use its access token.
	var grant map[string]any
	if err := json.Unmarshal(out, &grant); err != nil {
		t.Fatalf("parse grant %q: %v", out, err)
	}
	apiGetB(t, cfg, fmt.Sprint(grant["access_token"]), `{"status":"success","data":{}}`)
}

// deployNamespaceB deploys a branch without a sha and waits for the deployment in namespace to finish.
func deployNamespaceB(t *testing.T, api *Client, project, branch, namespace string) {
	t.Helper()
	api.deployAndWait(t, "deploy-no-sha", "deployEnvironmentBranch", namespace, Vars{"project": project, "branch": branch, "sha": ""})
}

// deleteAndExpectGoneB deletes an environment and waits until its URL returns the deleted status code.
func deleteAndExpectGoneB(t *testing.T, cfg Config, api *Client, project, branch, url string) {
	t.Helper()
	api.DeleteEnvironment(t, project, branch)
	Request{URL: url}.ReturnCode(t, cfg.DeletedStatusCode)
}

// addEnvironmentB creates a branch environment of the given type for a project.
func addEnvironmentB(t *testing.T, api *Client, name, project, environmentType string) {
	t.Helper()
	// Look up the project id, which the add mutation requires.
	token := api.UserToken(t)
	q := fmt.Sprintf(`query {projectByName(name:%q){id,name}}`, project)
	data := api.GraphQL(t, token, q)
	id := String(data, "projectByName", "id")
	if id == "" {
		t.Fatalf("project %s not found: %v", project, data)
	}
	// Create the environment.
	api.GraphQL(t, api.UserToken(t), RenderGQL(t, "add-environment", Vars{
		"name": name, "project_id": id, "deployType": "BRANCH",
		"deployBaseRef": name, "environmentType": environmentType,
	}))
}

// addProjectVariableB adds a project scoped variable and fails if the API does not echo it back.
func addProjectVariableB(t *testing.T, api *Client, project, name, value, scope string) {
	t.Helper()
	data := api.AdminQuery(t, "add-project-variable", Vars{"project": project, "envName": name, "envValue": value, "envScope": scope})
	if String(data, "addOrUpdateEnvVariableByName", "name") == "" {
		t.Fatalf("error adding environment variable: %v", data)
	}
}

// checkIngressAnnotationsB polls the ingress until every expected annotation is present with its value.
func checkIngressAnnotationsB(t *testing.T, namespace, ingress string, expected map[string]string) {
	t.Helper()
	for k, v := range expected {
		Eventually(t, "ingress "+ingress+" annotation "+k, 30, 10*time.Second, func() error {
			// Read the ingress and decode its annotations.
			out, err := Kubectl("-n", namespace, "get", "ingress", ingress, "-o", "json")
			if err != nil {
				return errf("%v: %s", err, out)
			}
			var ing struct {
				Metadata struct {
					Annotations map[string]string `json:"annotations"`
				} `json:"metadata"`
			}
			if err := json.Unmarshal([]byte(out), &ing); err != nil {
				return err
			}
			got, ok := ing.Metadata.Annotations[k]
			if !ok || got != v {
				return errf("annotation %s = %q (present=%v), want %q", k, got, ok, v)
			}
			return nil
		})
	}
}

// checkShortRouterURLB polls until the node ingress has a TLS host list whose first host fits the 63 char DNS
// limit and whose second (long) host does not, showing a short fallback host was generated.
func checkShortRouterURLB(t *testing.T, namespace string) {
	t.Helper()
	Eventually(t, "short router url in "+namespace, 30, 10*time.Second, func() error {
		out, err := Kubectl("-n", namespace, "get", "ingress", "-o", "json")
		if err != nil {
			return errf("%v: %s", err, out)
		}
		var list struct {
			Items []struct {
				Metadata struct {
					Name string `json:"name"`
				} `json:"metadata"`
				Spec struct {
					TLS []struct {
						Hosts []string `json:"hosts"`
					} `json:"tls"`
				} `json:"spec"`
			} `json:"items"`
		}
		if err := json.Unmarshal([]byte(out), &list); err != nil {
			return err
		}
		for _, item := range list.Items {
			// Only the node ingress is of interest.
			if item.Metadata.Name != "node" {
				continue
			}
			if len(item.Spec.TLS) == 0 {
				return errf("no tls entries: %s", strings.TrimSpace(out))
			}
			hosts := item.Spec.TLS[0].Hosts
			if len(hosts) < 2 {
				return errf("NUM_TLS_HOSTS: %d", len(hosts))
			}
			if len(hosts[0]) > 63 {
				return errf("FIRST_HOST_LEN: %d", len(hosts[0]))
			}
			if len(hosts[1]) < 63 {
				return errf("SECOND_HOST_LEN: %d", len(hosts[1]))
			}
			return nil
		}
		return errf("ingress node not found")
	})
}
