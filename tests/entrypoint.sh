#!/bin/bash
set -e

if [ ! -z "$SSH_PRIVATE_KEY" ]; then
  mkdir -p ~/.ssh
  echo -e "$SSH_PRIVATE_KEY" > ~/.ssh/id_rsa
  chmod 400 ~/.ssh/id_rsa
  rm -f $SSH_AUTH_SOCK
  eval $(ssh-agent -a $SSH_AUTH_SOCK)
  ssh-add ~/.ssh/id_rsa
fi

echo -e "Host * \n    StrictHostKeyChecking no" >> /etc/ssh/ssh_config

# Preserve the chart's legacy admin-token command.
if [ "$1" = "python3" ] && [ "$2" = "/ansible/tasks/api/admin_token.py" ]; then
  exec admin-token
fi

# Suite name (as used in the helm chart's tests list) to Go test function.
suite_to_test() {
  case "$1" in
    nginx) echo TestNginx ;;
    node) echo TestNode ;;
    python) echo TestPython ;;
    api) echo TestAPI ;;
    api-routes) echo TestAPIRoutes ;;
    bulk-deployment) echo TestBulkDeployment ;;
    deploytarget) echo TestDeployTarget ;;
    active-standby-kubernetes) echo TestActiveStandby ;;
    features-kubernetes) echo TestFeaturesKubernetes ;;
    features-kubernetes-2) echo TestFeaturesKubernetes2 ;;
    features-variables) echo TestFeaturesVariables ;;
    ssh-legacy) echo TestSSHLegacy ;;
    github) echo TestGithub ;;
    gitlab) echo TestGitlab ;;
    bitbucket) echo TestBitbucket ;;
    services) echo TestServices ;;
    services-2) echo TestServices2 ;;
    image-cache) echo TestImageCache ;;
    tasks) echo TestTasks ;;
    drush) echo TestDrush ;;
    project-clone) echo TestProjectClone ;;
    generic) echo TestGeneric ;;
    *) echo "$1" ;;
  esac
}

# Backwards compatible with the chart invoking
# `ansible-playbook ... /ansible/tests/<suite>.yaml`.
if [ "$1" = "ansible-playbook" ]; then
  suite=$(basename "${@: -1}" .yaml)
  exec e2e.test -test.v -test.timeout 2h -test.run "^$(suite_to_test "$suite")\$"
fi

if [ "$1" = "e2e" ]; then
  shift
  suite="$1"; shift
  exec e2e.test -test.v -test.timeout 2h -test.run "^$(suite_to_test "$suite")\$" "$@"
fi

exec "$@"
