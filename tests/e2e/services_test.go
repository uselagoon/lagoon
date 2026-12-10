//go:build e2e

package e2e

import "testing"

// TestServices deploys the services fixture and checks mariadb, postgres, mongo and storage respond.
func TestServices(t *testing.T) {
	// Run the shared services suite against each service endpoint.
	servicesSuiteD(t, "services", []string{
		"/mariadb?service=mariadb-10.5",
		"/mariadb?service=mariadb-10.11",
		"/postgres?service=postgres-13",
		"/postgres?service=postgres-15",
		"/mongo?service=mongo-4",
		"/storage?path=/app/files",
	})
}
