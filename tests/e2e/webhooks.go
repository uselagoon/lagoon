//go:build e2e

package e2e

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"fmt"
	"net/http"
	"os"
	"testing"
	"text/template"
)

//go:embed webhooks/*.json
var webhookFS embed.FS

var webhookTemplates = template.Must(template.New("webhooks").ParseFS(webhookFS, "webhooks/*.json"))

const webhookSecret = "fake-webhook-token"

// WebhookData is the set of values substituted into a webhook payload.
type WebhookData struct {
	Branch        string
	GitHashPush   string
	GitRepoSSHURL string
	GitPRNumber   int
	GitPRTitle    string
	GitPRBranch   string
	GitPRCommit   string
	GitBaseBranch string
	GitBaseCommit string
	Extra         map[string]string
}

func (d WebhookData) vars() map[string]any {
	m := map[string]any{
		"branch": d.Branch, "git_hash_push": d.GitHashPush, "git_repo_ssh_url": d.GitRepoSSHURL,
		"git_pr_number": d.GitPRNumber, "git_pr_title": d.GitPRTitle, "git_pr_branch": d.GitPRBranch,
		"git_pr_commit_hash": d.GitPRCommit, "git_base_branch": d.GitBaseBranch,
		"git_base_commit_hash": d.GitBaseCommit,
		"base_commit_hash":     d.GitBaseCommit, "pr_commit_hash": d.GitPRCommit,
		"pr_2nd_commit_hash": d.GitPRCommit,
	}
	gitHost := fmt.Sprintf("%s:%s", os.Getenv("GIT_HOST"), os.Getenv("GIT_PORT"))
	m["git_repo_full_name"] = "git/bitbucket"
	m["git_repo_url"] = "http://" + gitHost + "/git/bitbucket"
	m["bitbucket_git_repo"] = "http://" + gitHost + "/2.0/repositories/git/bitbucket"
	for k, v := range d.Extra {
		m[k] = v
	}
	return m
}

// SendWebhook posts a canned webhook. provider is github|gitlab|bitbucket, event is e.g. push, push-delete,
// push-skipdeploy, pullrequest-opened, pullrequest-closed, pullrequest-synchronize/updated.
func SendWebhook(t *testing.T, cfg Config, provider, event string, data WebhookData) {
	t.Helper()
	name := provider + "-" + event + ".json"
	var buf bytes.Buffer
	if err := webhookTemplates.ExecuteTemplate(&buf, name, data.vars()); err != nil {
		t.Fatalf("render webhook %s: %v", name, err)
	}
	target := cfg.WebhookURL
	header := http.Header{"Content-Type": {"application/json"}}
	switch provider {
	case "github":
		kind := "push"
		if len(event) > 11 && event[:11] == "pullrequest" {
			kind = "pull_request"
		}
		mac := hmac.New(sha256.New, []byte(webhookSecret))
		mac.Write(buf.Bytes())
		header.Set("User-Agent", "GitHub-Hookshot/eb03e36")
		header.Set("X-GitHub-Event", kind)
		header.Set("X-GitHub-Delivery", "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
		header.Set("X-Hub-Signature-256", "sha256="+hex.EncodeToString(mac.Sum(nil)))
	case "gitlab":
		kind := "Push Hook"
		if len(event) > 11 && event[:11] == "pullrequest" {
			kind = "Merge Request Hook"
		}
		header.Set("X-Gitlab-Event", kind)
		header.Set("X-Gitlab-Token", webhookSecret)
	case "bitbucket":
		target += "/?secret=" + webhookSecret
		key := "repo:push"
		switch event {
		case "pullrequest-opened":
			key = "pullrequest:created"
		case "pullrequest-updated":
			key = "pullrequest:updated"
		case "pullrequest-closed":
			key = "pullrequest:fulfilled"
		}
		header.Set("User-Agent", "Bitbucket-Webhooks/2.0")
		header.Set("X-Event-Key", key)
		header.Set("X-Hook-Uuid", "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
		header.Set("X-Request-Uuid", "cccccccc-cccc-cccc-cccccccccccc")
	default:
		t.Fatalf("unknown provider %s", provider)
	}
	req, _ := http.NewRequest(http.MethodPost, target, &buf)
	req.Header = header
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("post webhook: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		t.Fatalf("webhook %s returned %d", name, resp.StatusCode)
	}
}
