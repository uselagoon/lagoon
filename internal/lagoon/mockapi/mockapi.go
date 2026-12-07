package mockapi

import (
	"embed"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
)

//go:embed testdata/*
var f embed.FS

func graphql(w http.ResponseWriter, r *http.Request) {
	var p map[string]interface{}
	err := json.NewDecoder(r.Body).Decode(&p)
	if err != nil {
		fmt.Println(err)
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	var variables map[string]interface{}
	if val, ok := p["variables"]; ok {
		if val != nil {
			b, _ := json.Marshal(val)
			json.Unmarshal(b, &variables)
		}
	}
	// fmt.Println(variables)
	for t, i := range p {
		switch t {
		// if the request is a query, the value of the query (query and mutations) will be in `i`
		// it is an interface in go because its graphql, and not json
		// so you'd have to do some sort of comparison like this against known queries
		case "query":
			request := i.(string)
			a := []byte(`{"data":{}}`)
			if strings.Contains(request, "allProjects") {
				a = []byte(`{"data":{"allProjects":[]}}`)
				switch {
				case variables["gitUrl"].(string) == "git@github.com:amazeeio/lagoon-nginx-example.git":
					a, _ = f.ReadFile("testdata/allProjects.18.github.json")
				case variables["gitUrl"].(string) == "git@62cfac0b10da:root/example-project.git":
					a, _ = f.ReadFile("testdata/allProjects.18.gitlab.json")
				case variables["gitUrl"].(string) == "git@localhost:example/testrepo.git":
					a, _ = f.ReadFile("testdata/allProjects.18.gitea.json")
				case variables["gitUrl"].(string) == "ssh://git@localhost:7999/tes/testrepo.git":
					a, _ = f.ReadFile("testdata/allProjects.18.stash.json")
				case variables["gitUrl"].(string) == "ssh://git@localhost:10022/exampleuser/testrepository.git":
					a, _ = f.ReadFile("testdata/allProjects.18.gogs.json")
				case variables["gitUrl"].(string) == "git@bitbucket.org:aio-test/test.git":
					a, _ = f.ReadFile("testdata/allProjects.18.bitbucket.json")

				// polysite responses
				case variables["gitUrl"].(string) == "git@github.com:amazeeio/lagoon-nginx-example2.git":
					a, _ = f.ReadFile("testdata/allProjects.github.polysite.json")
				case variables["gitUrl"].(string) == "git@bitbucket.org:aio-test/test2.git":
					a, _ = f.ReadFile("testdata/allProjects.bitbucket.polysite.json")
				case variables["gitUrl"].(string) == "ssh://git@localhost:7999/tes/testrepo2.git":
					a, _ = f.ReadFile("testdata/allProjects.stash.polysite.json")
				case variables["gitUrl"].(string) == "git@62cfac0b10da:root/example-project2.git":
					a, _ = f.ReadFile("testdata/allProjects.gitlab.polysite.json")
				case variables["gitUrl"].(string) == "git@localhost:example/testrepo2.git":
					a, _ = f.ReadFile("testdata/allProjects.gitea.polysite.json")
				case variables["gitUrl"].(string) == "ssh://git@localhost:10022/exampleuser/testrepository2.git":
					a, _ = f.ReadFile("testdata/allProjects.gogs.polysite.json")

				// projects with no webhook token responses
				case variables["gitUrl"].(string) == "git@github.com:amazeeio/lagoon-nginx-example3.git":
					a, _ = f.ReadFile("testdata/allProjects.18.github.notoken.json")
				case variables["gitUrl"].(string) == "git@62cfac0b10da:root/example-project3.git":
					a, _ = f.ReadFile("testdata/allProjects.18.gitlab.notoken.json")
				case variables["gitUrl"].(string) == "git@localhost:example/testrepo3.git":
					a, _ = f.ReadFile("testdata/allProjects.18.gitea.notoken.json")
				case variables["gitUrl"].(string) == "ssh://git@localhost:7999/tes/testrepo3.git":
					a, _ = f.ReadFile("testdata/allProjects.18.stash.notoken.json")
				case variables["gitUrl"].(string) == "ssh://git@localhost:10022/exampleuser/testrepository3.git":
					a, _ = f.ReadFile("testdata/allProjects.18.gogs.notoken.json")
				case variables["gitUrl"].(string) == "git@bitbucket.org:aio-test/test3.git":
					a, _ = f.ReadFile("testdata/allProjects.18.bitbucket.notoken.json")

				// project registered with the ssh.bitbucket.org host
				case variables["gitUrl"].(string) == "git@ssh.bitbucket.org:aio-test/test4.git":
					a, _ = f.ReadFile("testdata/allProjects.280.bitbucket.ssh.json")
				}
			}
			if strings.Contains(request, "addOrUpdateEnvironment") {
				switch {
				case variables["name"].(string) == "test-branch":
					switch {
					case variables["project"].(float64) == 180:
						a, _ = f.ReadFile("testdata/addOrUpdateEnvironment.180.test-branch.json")
					case variables["project"].(float64) == 280:
						a, _ = f.ReadFile("testdata/addOrUpdateEnvironment.280.test-branch.json")
					default:
						a, _ = f.ReadFile("testdata/addOrUpdateEnvironment.18.test-branch.json")
					}
				case variables["name"].(string) == "dev":
					a, _ = f.ReadFile("testdata/addOrUpdateEnvironment.18.dev.json")
				case variables["name"].(string) == "pr-2":
					a, _ = f.ReadFile("testdata/addOrUpdateEnvironment.18.pr-2.json")
				case variables["name"].(string) == "promotedev":
					a, _ = f.ReadFile("testdata/addOrUpdateEnvironment.18.promotedev.json")
				case variables["name"].(string) == "deploy/production":
					a, _ = f.ReadFile("testdata/addOrUpdateEnvironment.18.deploy-production.json")
				case variables["name"].(string) == "dev-push":
					a, _ = f.ReadFile("testdata/addOrUpdateEnvironment.18.dev-push.json")
				case variables["name"].(string) == "pr-3":
					a, _ = f.ReadFile("testdata/addOrUpdateEnvironment.18.pr-3.json")
				case variables["name"].(string) == "promotemain":
					a, _ = f.ReadFile("testdata/addOrUpdateEnvironment.18.promotemain.json")
				}
			}
			if strings.Contains(request, "addDeployment") {
				switch {
				case variables["environment"].(float64) == 10:
					a, _ = f.ReadFile("testdata/addDeployment.18.test-branch.10.json")
				case variables["environment"].(float64) == 5:
					a, _ = f.ReadFile("testdata/addDeployment.18.dev.5.json")
				case variables["environment"].(float64) == 11:
					a, _ = f.ReadFile("testdata/addDeployment.18.pr-2.11.json")
				case variables["environment"].(float64) == 13:
					a, _ = f.ReadFile("testdata/addDeployment.18.promotedev.13.json")
				case variables["environment"].(float64) == 14:
					a, _ = f.ReadFile("testdata/addDeployment.18.deploy-production.14.json")
				case variables["environment"].(float64) == 15:
					a, _ = f.ReadFile("testdata/addDeployment.18.dev-push.15.json")
				case variables["environment"].(float64) == 16:
					a, _ = f.ReadFile("testdata/addDeployment.18.pr-3.16.json")
				case variables["environment"].(float64) == 17:
					a, _ = f.ReadFile("testdata/addDeployment.18.promotemain.17.json")
				case variables["environment"].(float64) == 18:
					a, _ = f.ReadFile("testdata/addDeployment.180.test-branch.18.json")
				case variables["environment"].(float64) == 19:
					a, _ = f.ReadFile("testdata/addDeployment.280.test-branch.19.json")
				}
			}
			if strings.Contains(request, "projectByName") {

				switch {
				case variables["name"].(string) == "demo-project1":
					a, _ = f.ReadFile("testdata/projectByName.18.json")
				case variables["name"].(string) == "demo-project2":
					a, _ = f.ReadFile("testdata/projectByName.180.json")
				case variables["name"].(string) == "demo-project3":
					a, _ = f.ReadFile("testdata/projectByName.280.json")
				}
			}
			if strings.Contains(request, "environmentById") {
				switch {
				case variables["id"].(float64) == 5:
					a, _ = f.ReadFile("testdata/environmentById.5.json")
				}
			}
			fmt.Fprintf(w, "%s", a)
		}
	}
	fmt.Fprintf(w, "")
}

// TestGraphQLServer is a test server used to test api responses
func TestGraphQLServer() *httptest.Server {
	mux := http.NewServeMux()
	mux.HandleFunc("/graphql", graphql)
	ts := httptest.NewServer(mux)
	return ts
}
