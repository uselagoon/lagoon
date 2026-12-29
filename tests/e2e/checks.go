//go:build e2e

package e2e

import (
	"crypto/tls"
	"io"
	"net/http"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"
)

const (
	checkAttempts = 90
	checkDelay    = 20 * time.Second
)

// Fast lets unit-style runs shrink retry timing.
var Fast = false

func attempts(n int) int {
	if Fast {
		return 1
	}
	return n
}

var sharedTransport = &http.Transport{
	TLSClientConfig:     &tls.Config{InsecureSkipVerify: true},
	IdleConnTimeout:     30 * time.Second,
	MaxIdleConnsPerHost: 4,
}

// Request describes an HTTP check; zero values mean defaults.
type Request struct {
	URL        string
	Host       string
	User       string
	Password   string
	NoRedirect bool
}

type Response struct {
	Status int
	Body   string
	Header http.Header
}

func (r Request) Do() (*Response, error) {
	client := &http.Client{
		Timeout:   30 * time.Second,
		Transport: sharedTransport,
	}
	if r.NoRedirect {
		client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	}
	req, err := http.NewRequest(http.MethodGet, r.URL, nil)
	if err != nil {
		return nil, err
	}
	if r.Host != "" {
		req.Host = r.Host
	}
	if r.User != "" {
		req.SetBasicAuth(r.User, r.Password)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	return &Response{Status: resp.StatusCode, Body: string(body), Header: resp.Header}, nil
}

func (r Request) poll(t *testing.T, desc string, check func(*Response) error) {
	t.Helper()
	Eventually(t, desc, attempts(checkAttempts), checkDelay, func() error {
		resp, err := r.Do()
		if err != nil {
			return err
		}
		return check(resp)
	})
}

// ContentContains polls until the body matches the regex expected.
func (r Request) ContentContains(t *testing.T, expected string) {
	t.Helper()
	re := regexp.MustCompile(expected)
	r.poll(t, r.URL+" contains "+expected, func(resp *Response) error {
		if !re.MatchString(resp.Body) {
			return errf("status %d, body %q does not match", resp.Status, resp.Body)
		}
		return nil
	})
}

// ContentAbsent fetches once and fails if the body matches the regex.
func (r Request) ContentAbsent(t *testing.T, unexpected string) {
	t.Helper()
	resp, err := r.Do()
	if err != nil {
		t.Fatal(err)
	}
	if resp.Status != http.StatusOK {
		t.Fatalf("%s returned status %d, want 200", r.URL, resp.Status)
	}
	if regexp.MustCompile(unexpected).MatchString(resp.Body) {
		t.Fatalf("%s unexpectedly contains %q", r.URL, unexpected)
	}
}

// ReturnCode polls until the response status equals code.
func (r Request) ReturnCode(t *testing.T, code int) {
	t.Helper()
	r.poll(t, r.URL+" returns "+strconv.Itoa(code), func(resp *Response) error {
		if resp.Status != code {
			return errf("status %d", resp.Status)
		}
		return nil
	})
}

// Redirects polls until a 301/302/308 whose Location matches the regex.
func (r Request) Redirects(t *testing.T, locationRegex string) {
	t.Helper()
	r.NoRedirect = true
	re := regexp.MustCompile(locationRegex)
	r.poll(t, r.URL+" redirects to "+locationRegex, func(resp *Response) error {
		switch resp.Status {
		case 301, 302, 308:
		default:
			return errf("status %d", resp.Status)
		}
		if !re.MatchString(resp.Header.Get("Location")) {
			return errf("location %q", resp.Header.Get("Location"))
		}
		return nil
	})
}

// HeaderEquals polls until the response header has exactly the value.
func (r Request) HeaderEquals(t *testing.T, header, value string) {
	t.Helper()
	r.poll(t, r.URL+" header "+header, func(resp *Response) error {
		if got := resp.Header.Get(header); got != value {
			return errf("header %s = %q, want %q", header, got, value)
		}
		return nil
	})
}

// HeaderAbsent fetches once and fails if the header is present.
func (r Request) HeaderAbsent(t *testing.T, header string) {
	t.Helper()
	resp, err := r.Do()
	if err != nil {
		t.Fatal(err)
	}
	if resp.Status != http.StatusOK {
		t.Fatalf("%s returned status %d, want 200", r.URL, resp.Status)
	}
	if _, ok := resp.Header[http.CanonicalHeaderKey(header)]; ok {
		t.Fatalf("%s unexpectedly has header %s", r.URL, header)
	}
}

// TimestampOlderThan polls until the body (unix seconds) is at least seconds older than now.
func (r Request) TimestampOlderThan(t *testing.T, seconds int64) {
	t.Helper()
	r.poll(t, r.URL+" timestamp", func(resp *Response) error {
		ts, err := strconv.ParseInt(strings.TrimSpace(resp.Body), 10, 64)
		if err != nil {
			return err
		}
		if time.Now().Unix()-ts < seconds {
			return errf("timestamp %d too recent", ts)
		}
		return nil
	})
}

// BranchDeployed checks the standard Lagoon env markers served by the test apps.
func BranchDeployed(t *testing.T, url, head, branch string) {
	t.Helper()
	req := Request{URL: url}
	req.ContentContains(t, "LAGOON_GIT_SHA="+head)
	if branch != "" {
		req.ContentContains(t, "LAGOON_GIT_BRANCH="+branch)
	}
	req.ContentContains(t, "LAGOON_GIT_SHA_BUILDTIME="+head)
	req.ContentContains(t, "LAGOON_GIT_BRANCH_BUILDTIME="+branch)
}

// Kubectl runs kubectl and returns stdout.
func Kubectl(args ...string) (string, error) {
	out, err := exec.Command("kubectl", args...).CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

// WaitPodSucceeded polls until the named pod reaches phase Succeeded.
func WaitPodSucceeded(t *testing.T, namespace, pod string, timeout time.Duration) {
	t.Helper()
	if err := waitPodSucceeded(namespace, pod, timeout); err != nil {
		t.Fatal(err)
	}
}

func waitPodSucceeded(namespace, pod string, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	var lastErr error
	for {
		out, err := Kubectl("-n", namespace, "get", "pod", pod, "-o", "jsonpath={.status.phase}")
		switch {
		case err != nil:
			lastErr = errf("%v: %s", err, out)
		case out == "Failed":
			return errf("pod %s failed", pod)
		case out == "Succeeded":
			return nil
		default:
			lastErr = errf("pod %s phase %s", pod, out)
		}
		if time.Now().After(deadline) || Fast {
			return lastErr
		}
		time.Sleep(10 * time.Second)
	}
}

// SSHCommand runs an ssh command and polls until stdout matches expected regex.
func SSHCommand(t *testing.T, user, host, port, command, expected string) {
	t.Helper()
	re := regexp.MustCompile(expected)
	Eventually(t, "ssh "+user+"@"+host+" "+command, attempts(30), 10*time.Second, func() error {
		args := append([]string{user + "@" + host, "-p", port}, strings.Fields(command)...)
		out, err := exec.Command("ssh", args...).Output()
		if err != nil {
			return errf("ssh failed: %v", err)
		}
		if !re.Match(out) {
			return errf("output %q does not match %q", out, expected)
		}
		return nil
	})
}
