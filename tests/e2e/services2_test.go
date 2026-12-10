//go:build e2e

package e2e

import "testing"

// TestServices2 deploys the services-2 fixture and checks solr, redis and opensearch respond.
func TestServices2(t *testing.T) {
	// Run the shared services suite against each service endpoint.
	servicesSuiteD(t, "services-2", []string{
		"/solr?service=solr-8",
		"/redis?service=redis-7",
		"/opensearch?service=opensearch-2",
	})
}
