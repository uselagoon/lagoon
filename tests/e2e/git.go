//go:build e2e

package e2e

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// Repo is a local working copy pushed to the test git server.
type Repo struct {
	Name string
	Dir  string
	cfg  Config
	Head string
}

func run(t *testing.T, dir string, name string, args ...string) string {
	t.Helper()
	cmd := exec.Command(name, args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("%s %s: %v\n%s", name, strings.Join(args, " "), err, out)
	}
	return strings.TrimSpace(string(out))
}

// InitRepo creates an empty repo (named like "generic.git") with the origin remote set.
func InitRepo(t *testing.T, cfg Config, name string) *Repo {
	t.Helper()
	dir := filepath.Join(cfg.WorkDir, name)
	if err := os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	run(t, dir, "git", "init")
	run(t, dir, "git", "remote", "add", "origin", cfg.GitRepoPrefix+name)
	return &Repo{Name: name, Dir: dir, cfg: cfg}
}

// URL is the ssh url the Lagoon API uses to clone the repo.
func (r *Repo) URL() string { return r.cfg.LocalGitURL + "/" + r.Name }

// HTTPURL is the http url used for organization projects.
func (r *Repo) HTTPURL() string { return r.cfg.LocalGitHTTPURL + "/" + r.Name }

// Checkout switches to (creating if needed) the branch.
func (r *Repo) Checkout(t *testing.T, branch string) {
	t.Helper()
	cmd := exec.Command("git", "checkout", "-b", branch)
	cmd.Dir = r.Dir
	if err := cmd.Run(); err != nil {
		run(t, r.Dir, "git", "checkout", branch)
	}
}

// CopyFiles rsyncs a directory from the test files tree into the repo, like ansible's synchronize.
func (r *Repo) CopyFiles(t *testing.T, files string) {
	t.Helper()
	src := filepath.Join(r.cfg.FilesDir, files)
	run(t, r.Dir, "rsync", "-a", strings.TrimSuffix(src, "/")+"/", r.Dir+"/")
}

// Overwrite replaces dest (relative to the repo) with the contents of src (relative to the repo).
func (r *Repo) Overwrite(t *testing.T, src, dest string) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(r.Dir, src))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(r.Dir, dest), data, 0o644); err != nil {
		t.Fatal(err)
	}
}

// CommitPush checks out branch, adds everything, commits, force pushes and records HEAD.
func (r *Repo) CommitPush(t *testing.T, branch string) string {
	t.Helper()
	r.Checkout(t, branch)
	run(t, r.Dir, "git", "add", ".")
	run(t, r.Dir, "git", "commit", "-m", "push", "--allow-empty")
	run(t, r.Dir, "git", "push", "--force", "origin", branch)
	return r.refreshHead(t)
}

// AddFilesAndPush copies files into the repo then commits and pushes the branch.
func (r *Repo) AddFilesAndPush(t *testing.T, files, branch string) string {
	t.Helper()
	r.Checkout(t, branch)
	r.CopyFiles(t, files)
	return r.CommitPush(t, branch)
}

// EmptyCommitPush adds an empty commit on branch and pushes it.
func (r *Repo) EmptyCommitPush(t *testing.T, branch string) string {
	t.Helper()
	return r.emptyCommit(t, branch, "empty commit")
}

// SkipDeployCommitPush adds an empty commit containing [skip deploy] and pushes it.
func (r *Repo) SkipDeployCommitPush(t *testing.T, branch string) string {
	t.Helper()
	return r.emptyCommit(t, branch, "empty commit but [skip deploy]")
}

func (r *Repo) emptyCommit(t *testing.T, branch, msg string) string {
	t.Helper()
	r.Checkout(t, branch)
	run(t, r.Dir, "git", "commit", "-m", msg, "--allow-empty")
	run(t, r.Dir, "git", "push", "--force", "origin", branch)
	return r.refreshHead(t)
}

func (r *Repo) refreshHead(t *testing.T) string {
	t.Helper()
	r.Head = run(t, r.Dir, "git", "rev-parse", "HEAD")
	t.Logf("%s head: %s", r.Name, r.Head)
	return r.Head
}
