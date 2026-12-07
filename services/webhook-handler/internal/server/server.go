package server

import (
	"bytes"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"slices"
	"strings"

	"github.com/drone/go-scm/scm"
	"github.com/drone/go-scm/scm/driver/bitbucket"
	"github.com/drone/go-scm/scm/driver/gitea"
	"github.com/drone/go-scm/scm/driver/github"
	"github.com/drone/go-scm/scm/driver/gitlab"
	"github.com/drone/go-scm/scm/driver/gogs"
	"github.com/drone/go-scm/scm/driver/stash"
	"github.com/gorilla/mux"
	"github.com/uselagoon/lagoon/internal/events"
	"github.com/uselagoon/lagoon/internal/lagoon"
	"github.com/uselagoon/lagoon/internal/messaging"
	syshook "github.com/uselagoon/lagoon/services/webhook-handler/internal/gitlab"
	lagooncrd "github.com/uselagoon/remote-controller/api/lagoon/v1beta2"
)

type Server struct {
	Router          *mux.Router
	Messaging       messaging.Messaging
	GitlabAPI       syshook.GitlabAPI
	LagoonAPI       lagoon.LagoonAPI
	Debug           bool
	VerboseResponse bool // used for verifying webhooks are processed properly
}

var errIdentityResolved = errors.New("resolving identity")

func (s *Server) Initialize() {
	s.Router = mux.NewRouter()
	s.Router.HandleFunc("/", s.handleWebhookPost).Methods("POST")
	s.Router.HandleFunc("/", s.handleWebhookGet).Methods("GET")
}

func (s *Server) Run(addr string) {
	log.Fatal(http.ListenAndServe(addr, s.Router))
}

func (s *Server) handleWebhookPost(w http.ResponseWriter, r *http.Request) {
	var err error
	var webhook scm.Webhook
	var client *scm.Client
	var isGit bool
	var gitType, reqUUID, event string
	var body []byte

	if r.Header.Get("X-GitHub-Event") != "" {
		client = github.NewDefault()
		isGit = true
		gitType = "github"
		event = r.Header.Get("X-GitHub-Event")
		reqUUID = r.Header.Get("X-GitHub-Delivery")
	}
	if r.Header.Get("X-Gogs-Event") != "" {
		// pass an empty url we only need the webhook parse capability
		client, _ = gogs.New("")
		isGit = true
		gitType = "gogs"
		event = r.Header.Get("X-Gogs-Event")
		reqUUID = r.Header.Get("X-Gogs-Delivery")
	}
	if r.Header.Get("X-Gitea-Event") != "" {
		// pass an empty url we only need the webhook parse capability
		client, _ = gitea.New("")
		isGit = true
		gitType = "gitea"
		event = r.Header.Get("X-Gitea-Event")
		reqUUID = r.Header.Get("X-Gitea-Delivery")
	}
	// azure might not be usable https://github.com/uselagoon/lagoon/issues/3470#issuecomment-1607066097
	// if r.Header.Get("X-Lagoon-Azure-Devops") != "" {
	// 	// pass an empty url we only need the webhook parse capability
	// 	client, _ = azure.New("", "none", "")
	// 	isGit = true
	// 	gitType = "azure"
	// 	event = r.Header.Get("X-Lagoon-Azure-Devops")
	// 	reqUUID = uuid.New().String()
	// }
	// check if stash or bitbucket
	if r.Header.Get("X-Event-Key") != "" {
		if slices.Contains(
			// stash event types
			[]string{"repo:refs_changed", "pr:opened", "pr:from_ref_updated", "pr:modified", "pr:declined", "pr:deleted", "pr:merged"},
			r.Header.Get("X-Event-Key"),
		) {
			client = stash.NewDefault()
			isGit = true
			gitType = "stash"
		} else {
			client = bitbucket.NewDefault()
			isGit = true
			gitType = "bitbucket"
		}
		event = r.Header.Get("X-Event-Key")
		reqUUID = r.Header.Get("X-Request-UUID")
	}
	if r.Header.Get("X-Gitlab-Event") != "" {
		defer r.Body.Close()
		body, err = io.ReadAll(r.Body)
		if err != nil {
			respondWithError(w, http.StatusBadRequest, "invalid request body")
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
		if r.Header.Get("X-Gitlab-Event") == "System Hook" {
			// drone scm doesn't process gitlab system hooks that we need
			// handle them ourselves here
			// Ensure the system hook came from gitlab
			if r.Header.Get("X-Gitlab-Token") == "" || r.Header.Get("X-Gitlab-Token") != s.GitlabAPI.GitlabSystemHookToken {
				respondWithError(w, http.StatusBadRequest, "gitlab system hook secret verification failed")
				return
			}
			sh, err := syshook.New(s.GitlabAPI, s.LagoonAPI, s.Messaging)
			if err != nil {
				respondWithError(w, http.StatusBadRequest, err.Error())
				return
			}
			if err = sh.HandleSystemHook(body); err != nil {
				respondWithError(w, http.StatusBadRequest, err.Error())
				return
			}
			return
		}
		client = gitlab.NewDefault()
		isGit = true
		gitType = "gitlab"
		eventBody := map[string]any{}
		if err := json.Unmarshal(body, &eventBody); err != nil {
			respondWithError(w, http.StatusBadRequest, "invalid request body")
			return
		}
		if v, ok := eventBody["object_kind"].(string); ok && v != "" {
			event = v
		} else if v, ok := eventBody["event_name"].(string); ok && v != "" {
			event = v
		} else {
			respondWithError(w, http.StatusBadRequest, "unable to determine gitlab event type")
			return
		}
		reqUUID = r.Header.Get("X-Gitlab-Event-UUID")
	}
	if isGit {
		if body == nil {
			defer r.Body.Close()
			body, err = io.ReadAll(r.Body)
			if err != nil {
				respondWithError(w, http.StatusBadRequest, "invalid request body")
				return
			}
		}

		e := events.New(s.LagoonAPI, s.Messaging)
		querySecret := r.URL.Query().Get("secret")

		var candidateProjects []lagoon.Project
		var resolveErr error
		resolved := false

		resolveProjects := func(wh scm.Webhook) {
			if resolved {
				return
			}
			resolved = true

			sshURL := wh.Repository().CloneSSH
			gitURL := wh.Repository().Clone
			if gitType == "bitbucket" {
				gitURL = wh.Repository().Link
				sshURL = events.BitBucketGitURL(wh.Repository().Link, fmt.Sprintf("%s/%s", wh.Repository().Namespace, wh.Repository().Name))
			}
			candidateProjects, resolveErr = e.GetProjectsByGitURLMinimal(gitType, sshURL, gitURL)
		}

		// first parse call is to learn the repo identity so we can look up projects.
		// the secret func always returns errIdentityResolved, so that is the only error we expect back.
		// any other error means parsing failed for a different reason and the webhook can't be trusted.
		// the webhook is reused below for any project that has webhook verification disabled.
		r.Body = io.NopCloser(bytes.NewReader(body))
		unverifiedWebhook, parseErr := client.Webhooks.Parse(r, func(wh scm.Webhook) (string, error) {
			resolveProjects(wh)
			return "", errIdentityResolved
		})

		if !errors.Is(parseErr, errIdentityResolved) || !resolved {
			respondWithError(w, http.StatusBadRequest, "invalid webhook payload")
			return
		}

		if resolveErr != nil || len(candidateProjects) == 0 {
			respondWithError(w, http.StatusBadRequest, "unable to resolve project for webhook")
			return
		}

		// actually check the project webhooks now to see which ones are verfied and which ones are not
		// verified projects will be placed into `validProjects`, otherwise they are excluded
		// `verifiedWebhook` is used afterwards when interacting with the scm resource
		validProjects, excludedProjects, verifiedWebhook, verifyErr := s.verifyAgainstProjects(
			client, r, body, querySecret, candidateProjects, unverifiedWebhook,
		)

		if len(excludedProjects) > 0 {
			var names []string
			for _, p := range excludedProjects {
				names = append(names, p.Name)
			}
			log.Printf("webhook signature invalid for project(s): %s", strings.Join(names, ", "))
		}

		if verifyErr != nil || len(validProjects) == 0 {
			respondWithError(w, http.StatusBadRequest, "unable to resolve project for webhook")
			return
		}

		webhook = verifiedWebhook

		if webhook != nil {
			var response []events.Response
			var err error
			switch scmWebhook := webhook.(type) {
			case *scm.PushHook:
				if gitType == "bitbucket" {
					// ugh drone replaces the clone urls https://github.com/drone/go-scm/blob/v1.40.6/scm/driver/bitbucket/webhook.go#L752-L753
					// they leave it placed in scmWebhook.Repo.Link so we will just use that
					scmWebhook.Repo.Clone = scmWebhook.Repo.Link
					scmWebhook.Repo.CloneSSH = events.BitBucketGitURL(scmWebhook.Repo.Link, fmt.Sprintf("%s/%s", scmWebhook.Repo.Namespace, scmWebhook.Repo.Name))
				}
				response, err = e.HandlePush(gitType, event, reqUUID, validProjects, scmWebhook)
			case *scm.BranchHook:
				if gitType == "bitbucket" {
					scmWebhook.Repo.Clone = scmWebhook.Repo.Link
					scmWebhook.Repo.CloneSSH = events.BitBucketGitURL(scmWebhook.Repo.Link, fmt.Sprintf("%s/%s", scmWebhook.Repo.Namespace, scmWebhook.Repo.Name))
				}
				response, err = e.HandleBranch(gitType, event, reqUUID, validProjects, scmWebhook)
			case *scm.PullRequestHook:
				if gitType == "bitbucket" {
					scmWebhook.Repo.Clone = scmWebhook.Repo.Link
					scmWebhook.Repo.CloneSSH = events.BitBucketGitURL(scmWebhook.Repo.Link, fmt.Sprintf("%s/%s", scmWebhook.Repo.Namespace, scmWebhook.Repo.Name))
				}
				response, err = e.HandlePull(gitType, event, reqUUID, validProjects, scmWebhook)
			case *scm.TagHook:
				// future?
				// respond with 200 code, even though this is an error
				// this is to prevent some git solutions from disabling webhooks
				respondWithJSON(w, http.StatusOK, map[string]string{"error": "tags events are currently unsupported"})
				return
			}
			if err != nil {
				if len(response) > 0 {
					var errs []string
					for _, i := range response {
						if i.Error != nil {
							errs = append(errs, i.Error.Error())
						}
					}
					log.Println("Errors:", strings.Join(errs, ";"))
				} else {
					log.Println("Error:", err)
				}
				// respond with 200 code, even though this is an error
				// this is to prevent some git solutions from disabling webhooks
				respondWithJSON(w, http.StatusOK, map[string]string{"error": "invalid resquest payload"})
				return
			}
			if s.VerboseResponse {
				respondWithJSON(w, http.StatusOK, map[string]interface{}{"response": response})
			} else {
				newResp := []events.Response{}
				for _, resp := range response {
					buildData := &lagooncrd.LagoonBuild{}
					err := json.Unmarshal([]byte(resp.Response), buildData)
					if err != nil {
						// environment removal
						newResp = append(newResp, events.Response{Project: resp.Project})
					} else {
						// environment deployment
						newResp = append(newResp, events.Response{Project: buildData.Spec.Project.Name, Response: buildData.Name})
					}
				}
				respondWithJSON(w, http.StatusOK, map[string]interface{}{"response": newResp})
			}
			return
		}
	}
}

// verifyAgainstProjects checks the webhook signature against every distinct
// token (project, then org level) implied by the given projects.
//
// a project whose WebhookToken is empty is treated as verified automatically
// this is the supported way for a user to temporarily disable webhook
// signature verification for that project, and the already-parsed
// unverifiedWebhook payload is used for it directly, without attempting any
// cryptographic check.
//
// for every other project, its own token is checked first, then its org
// token (if present) as a fallback. Each distinct token is verified at most
// once and the result cached, since verification only depends on token+
// payload, not which project it belongs to.
//
// returns the projects that passed (validProjects) and failed
// (excludedProjects), plus a parsed webhook to use downstream: preferring one
// that was verified, falling back to the unverified parse
// only if every valid project got there via an empty token.
func (s *Server) verifyAgainstProjects(
	client *scm.Client,
	r *http.Request,
	body []byte,
	querySecret string,
	projects []lagoon.Project,
	unverifiedWebhook scm.Webhook,
) (validProjects []lagoon.Project, excludedProjects []lagoon.Project, webhook scm.Webhook, err error) {
	tokenValid := map[string]bool{}
	tokenChecked := map[string]bool{}

	checkToken := func(token string) bool {
		if token == "" {
			return false
		}
		if tokenChecked[token] {
			return tokenValid[token]
		}
		tokenChecked[token] = true

		r.Body = io.NopCloser(bytes.NewReader(body))
		wh, verifyErr := client.Webhooks.Parse(r, func(scm.Webhook) (string, error) {
			if querySecret != "" && subtle.ConstantTimeCompare([]byte(querySecret), []byte(token)) == 1 {
				return "", nil // query param match bypasses hash check
			}
			return token, nil
		})

		ok := verifyErr == nil
		if verifyErr != nil && !errors.Is(verifyErr, scm.ErrSignatureInvalid) {
			// error is not signature invalid, so probably problem with the payload, log the error
			log.Printf("webhook verification failed for a reason other than signature mismatch: %v", verifyErr)
		}
		tokenValid[token] = ok
		if ok && webhook == nil {
			webhook = wh
		}
		return ok
	}

	for _, p := range projects {
		if p.WebhookToken == "" {
			// verification explicitly disabled for this project as webhookToken is removed
			validProjects = append(validProjects, p)
			if webhook == nil {
				webhook = unverifiedWebhook
			}
			continue
		}

		// check the project token first
		valid := checkToken(p.WebhookToken)
		if !valid && p.OrganizationDetails != nil {
			// if project token is invalid, check against organization
			valid = checkToken(p.OrganizationDetails.WebhookToken)
		}
		if valid {
			validProjects = append(validProjects, p)
		} else {
			excludedProjects = append(excludedProjects, p)
		}
	}

	if len(validProjects) == 0 {
		err = fmt.Errorf("no valid webhook signature for any candidate project")
	}
	return validProjects, excludedProjects, webhook, err
}

func (s *Server) handleWebhookGet(w http.ResponseWriter, r *http.Request) {
	var p map[string]interface{}
	decoder := json.NewDecoder(r.Body)
	if err := decoder.Decode(&p); err != nil {
		respondWithError(w, http.StatusBadRequest, "invalid resquest payload")
		return
	}
	defer r.Body.Close()
}

func respondWithError(w http.ResponseWriter, code int, message string) {
	respondWithJSON(w, code, map[string]string{"error": message})
}

func respondWithJSON(w http.ResponseWriter, code int, payload interface{}) {
	response, _ := json.Marshal(payload)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	w.Write(response)
}
