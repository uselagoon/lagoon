#!/bin/bash

set -eo pipefail

#####################
# Utility Functions #
#####################

function is_keycloak_running {
    curl -s -w "%{http_code}" http://localhost:8080/auth/admin/realms
    local http_code=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:8080/auth/admin/realms)
    if [[ $http_code -eq 401 ]]; then
        return 0
    else
        return 1
    fi
}

# Ensure client secrets always match environment variables
function sync_client_secrets {
  echo Syncing client secrets

  AUTH_SERVER_CLIENT_ID=$(/opt/keycloak/bin/kcadm.sh get -r ${KEYCLOAK_REALM:-master} clients?clientId=auth-server --config $CONFIG_PATH | jq -r '.[0]["id"]')
  /opt/keycloak/bin/kcadm.sh update clients/$AUTH_SERVER_CLIENT_ID -s secret=$KEYCLOAK_AUTH_SERVER_CLIENT_SECRET --config $CONFIG_PATH -r ${KEYCLOAK_REALM:-master}

  API_CLIENT_ID=$(/opt/keycloak/bin/kcadm.sh get -r ${KEYCLOAK_REALM:-master} clients?clientId=api --config $CONFIG_PATH | jq -r '.[0]["id"]')
  /opt/keycloak/bin/kcadm.sh update clients/$API_CLIENT_ID -s secret=$KEYCLOAK_API_CLIENT_SECRET --config $CONFIG_PATH -r ${KEYCLOAK_REALM:-master}

  SERVICE_API_CLIENT_ID=$(/opt/keycloak/bin/kcadm.sh get -r ${KEYCLOAK_REALM:-master} clients?clientId=service-api --config $CONFIG_PATH | jq -r '.[0]["id"]')
  /opt/keycloak/bin/kcadm.sh update clients/$SERVICE_API_CLIENT_ID -s secret=$KEYCLOAK_SERVICE_API_CLIENT_SECRET --config $CONFIG_PATH -r ${KEYCLOAK_REALM:-master}
  /opt/keycloak/bin/kcadm.sh add-roles --config $CONFIG_PATH -r ${KEYCLOAK_REALM:-master} --uusername service-account-service-api --cclientid realm-management --rolename view-realm

  LAGOON_UI_OIDC_CLIENT_ID=$(/opt/keycloak/bin/kcadm.sh get -r ${KEYCLOAK_REALM:-master} clients?clientId=lagoon-ui-oidc --config $CONFIG_PATH | jq -r '.[0]["id"]')
  /opt/keycloak/bin/kcadm.sh update clients/$LAGOON_UI_OIDC_CLIENT_ID -s secret=$KEYCLOAK_LAGOON_UI_OIDC_CLIENT_SECRET --config $CONFIG_PATH -r ${KEYCLOAK_REALM:-master}

  if [ "$KEYCLOAK_LAGOON_OPENSEARCH_SYNC_CLIENT_SECRET" ]; then
    LAGOON_OPENSEARCH_SYNC_CLIENT_ID=$(/opt/keycloak/bin/kcadm.sh get -r "${KEYCLOAK_REALM:-master}" clients?clientId=lagoon-opensearch-sync --config "$CONFIG_PATH" | jq -r '.[0]["id"]')
    /opt/keycloak/bin/kcadm.sh update "clients/$LAGOON_OPENSEARCH_SYNC_CLIENT_ID" -s "secret=$KEYCLOAK_LAGOON_OPENSEARCH_SYNC_CLIENT_SECRET" --config "$CONFIG_PATH" -r "${KEYCLOAK_REALM:-master}"
  fi
}


function import_lagoon_realm {
  # handle importing a realm from a snapshot of a raw install
    if /opt/keycloak/bin/kcadm.sh get realms/$KEYCLOAK_REALM --config $CONFIG_PATH > /dev/null; then
        echo "Realm $KEYCLOAK_REALM is already created, skipping initial setup"
        return 0
    fi
    echo Importing realm
    /opt/keycloak/bin/kcadm.sh create realms --config $CONFIG_PATH -f /lagoon/seed/lagoon-realm-base-import.json
    echo realm import complete
}

function configure_lagoon_realm {
    if /opt/keycloak/bin/kcadm.sh get realms/$KEYCLOAK_REALM --config $CONFIG_PATH > /dev/null; then
        echo "Realm $KEYCLOAK_REALM is already created, skipping initial setup"
        return 0
    fi

    if [ $KEYCLOAK_REALM ]; then
        echo Creating realm $KEYCLOAK_REALM
        /opt/keycloak/bin/kcadm.sh create realms --config $CONFIG_PATH -s realm=$KEYCLOAK_REALM -s enabled=true
    fi

    if [ "$KEYCLOAK_REALM_ROLES" ]; then
        for role in ${KEYCLOAK_REALM_ROLES//,/ }; do
            echo Creating role $role
            /opt/keycloak/bin/kcadm.sh create roles --config $CONFIG_PATH -r ${KEYCLOAK_REALM:-master} -s name=${role}
        done
    fi
    # Configure keycloak for ui
    echo Creating client lagoon-ui
    echo '{"clientId": "lagoon-ui", "publicClient": true, "webOrigins": ["*"], "redirectUris": ["*"]}' | /opt/keycloak/bin/kcadm.sh create clients --config $CONFIG_PATH -r ${KEYCLOAK_REALM:-master} -f -
    echo Creating mapper for lagoon-ui "lagoon-uid"
    CLIENT_ID=$(/opt/keycloak/bin/kcadm.sh get  -r lagoon clients?clientId=lagoon-ui --config $CONFIG_PATH | jq -r '.[0]["id"]')
    echo '{"protocol":"openid-connect","config":{"id.token.claim":"true","access.token.claim":"true","userinfo.token.claim":"true","user.attribute":"lagoon-uid","claim.name":"lagoon.user_id","jsonType.label":"int","multivalued":""},"name":"Lagoon User ID","protocolMapper":"oidc-usermodel-attribute-mapper"}' | /opt/keycloak/bin/kcadm.sh create -r ${KEYCLOAK_REALM:-master} clients/$CLIENT_ID/protocol-mappers/models --config $CONFIG_PATH -f -

    # don't use KEYCLOAK_REALM_SETTINGS, use the 'configure_realm_settings' way to pass values from a file (inject by configmap/volume mount)
    if [ "$KEYCLOAK_REALM_SETTINGS" ]; then
        echo Applying extra Realm settings
        echo $KEYCLOAK_REALM_SETTINGS | /opt/keycloak/bin/kcadm.sh update realms/${KEYCLOAK_REALM:-master} --config $CONFIG_PATH -f -
    fi

    if [ $KEYCLOAK_LAGOON_ADMIN_USERNAME ]; then
        echo Creating user $KEYCLOAK_LAGOON_ADMIN_USERNAME
        # grep would have been nice instead of the double sed, but we don't have gnu grep available, only the busybox grep which is very limited
        local user_id=$(echo '{"username": "'$KEYCLOAK_LAGOON_ADMIN_USERNAME'", "enabled": true}' \
        | /opt/keycloak/bin/kcadm.sh create users --config $CONFIG_PATH -r ${KEYCLOAK_REALM:-master} -f - 2>&1  | sed -e 's/Created new user with id //g' -e "s/'//g")
        echo "Created user with id ${user_id}"
        /opt/keycloak/bin/kcadm.sh update users/${user_id}/reset-password --config $CONFIG_PATH -r ${KEYCLOAK_REALM:-master} -s type=password -s value=${KEYCLOAK_LAGOON_ADMIN_PASSWORD} -s temporary=false -n
        echo "Set password for user ${user_id}"

        /opt/keycloak/bin/kcadm.sh add-roles --config $CONFIG_PATH -r ${KEYCLOAK_REALM:-master} --uid ${user_id} --rolename admin
        echo "Gave user '$KEYCLOAK_LAGOON_ADMIN_USERNAME' the role 'admin'"
    fi
}

function configure_admin_email {
  # Configure the admin user with an email address so that email configuration can be enabled in the lagoon realm
  # this will always update the email address of the admin user if it is defined
  if [ "$KEYCLOAK_ADMIN_EMAIL" != "" ]; then
    echo Configuring admin user email to ${KEYCLOAK_ADMIN_EMAIL}
    ADMIN_USER_ID=$(/opt/keycloak/bin/kcadm.sh get users -r master --config $CONFIG_PATH -q username=admin | jq -r '.[0]|.id')
    /opt/keycloak/bin/kcadm.sh update users/${ADMIN_USER_ID} --config $CONFIG_PATH -s "email=${KEYCLOAK_ADMIN_EMAIL}"
  fi

}

function configure_smtp_settings {
  # this checks if the file containing the json data for email configuration exists
  if [ "$KEYCLOAK_ADMIN_EMAIL" == "" ] && [ -f "/lagoon/keycloak/keycloak-smtp-settings.json" ]; then
    echo "Admin email must be set to configure lagoon realm email server settings"
    return 0
  fi
  if [ -f "/lagoon/keycloak/keycloak-smtp-settings.json" ]; then
    echo Configuring lagoon realm email server settings
    /opt/keycloak/bin/kcadm.sh update realms/lagoon --config $CONFIG_PATH -f /lagoon/keycloak/keycloak-smtp-settings.json
  fi

}

function configure_realm_settings {
  # this checks if the file containing the json data for realm settings exists
  if [ -f "/lagoon/keycloak/keycloak-realm-settings.json" ]; then
    echo Configuring lagoon realm settings
    /opt/keycloak/bin/kcadm.sh update realms/lagoon --config $CONFIG_PATH -f /lagoon/keycloak/keycloak-realm-settings.json
  fi

}

function configure_lagoon_redirect_uris {
  # this will always run, and will always ensure that the redirect uris are up to date
  # changes to redirect uris should be made via the chart/envvars
  # the value of this variable is a comma separated list of redirect uris
  # eg KEYCLOAK_LAGOON_UI_CLIENT_REDIRECT_URIS="http://localhost:8888/redirect1,http://localhost:8888/redirect2"
  #
  if [ "$KEYCLOAK_LAGOON_UI_CLIENT_REDIRECT_URIS" != "" ]; then
    echo "Updating lagoon-ui redirect URIs"
    redirect_uris=$(echo $KEYCLOAK_LAGOON_UI_CLIENT_REDIRECT_URIS | tr "," "\n")
    update_redirect_uri="["
    for addr in $redirect_uris;do
        update_redirect_uri+="\"$addr\","
    done
    update_redirect_uri=$(echo $update_redirect_uri | sed 's/,*$//g')]
    LAGOON_UI_CLIENT_ID=$( /opt/keycloak/bin/kcadm.sh get  -r lagoon clients?clientId=lagoon-ui --config $CONFIG_PATH | jq -r '.[0]["id"]')
     /opt/keycloak/bin/kcadm.sh update clients/${LAGOON_UI_CLIENT_ID} -s redirectUris=$update_redirect_uri --config "$CONFIG_PATH" -r ${KEYCLOAK_REALM:-master}
  fi
}

function configure_admin_api_client {
  # this client is used by the lagoon api to perform actions against keycloak without needing to use the username and password
  # this allows for configuring the username and password of the admin account with 2fa if required
  admin_api_client_id=$(/opt/keycloak/bin/kcadm.sh get -r master clients?clientId=admin-api --config $CONFIG_PATH)
  if [ "$admin_api_client_id" != "[ ]" ]; then
      echo "Client admin-api is already created, skipping basic setup"
      return 0
  fi
  echo Creating client admin-api
  echo '{"clientId": "admin-api", "publicClient": false, "standardFlowEnabled": false, "serviceAccountsEnabled": true, "secret": "'${KEYCLOAK_ADMIN_API_CLIENT_SECRET}'"}' | /opt/keycloak/bin/kcadm.sh create clients --config $CONFIG_PATH -r master -f -
  ADMIN_API_CLIENT_ID=$(/opt/keycloak/bin/kcadm.sh get -r master clients?clientId=admin-api --config $CONFIG_PATH | jq -r '.[0]["id"]')
  echo Enable fine grained permissions
  /opt/keycloak/bin/kcadm.sh update clients/$ADMIN_API_CLIENT_ID/management/permissions --config $CONFIG_PATH -r master -s enabled=true

	/opt/keycloak/bin/kcadm.sh add-roles -r master --uusername service-account-admin-api --rolename admin --config $CONFIG_PATH
}

##############
# Migrations #
##############

# This script runs on every keycloak startup and needs to be idempotent. It also
# has to handle both use cases of installing a fresh keycloak (new cluster, CI,
# etc) and updating existing ones (e.g, prod). For those reasons, every
# migration must be designed to run __only once__ per keycloak install. Once a
# function is released, it should be considered "final."
#
# The "standard" update mechanism is to first check if some data exists that
# would've been created by the function, and halting execution if found.

function check_migrations_version {
  CLIENT_ID=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients?clientId=api --config $CONFIG_PATH | jq -r '.[0]["id"]')
  view_all_orgs=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients/$CLIENT_ID/authz/resource-server/permission?name=View+All+Organizations --config $CONFIG_PATH)

  if [ "$view_all_orgs" != "[ ]" ]; then
      # migrations are all good :D
      return 0
  fi

  # migrations are no good :'(
  echo ""
  echo "Keycloak startup has been halted because your migrations are not up to date for the version of Lagoon you're installing."
  echo "The reason you're seeing this is because you've likely upgraded your Lagoon version too far outside of our recommended upgrade process."
  echo "This halt is done to protect your installation until all the migrations are up to date."
  echo ""
  echo "To run all the previous migrations, you will need to manually downgrade the keycloak image in kubernetes."
  echo "Use the following image version, making note of the image version before the change, as this will need to be reverted"
  echo ""
  echo "  uselagoon/keycloak:v2.17.0"
  echo ""
  echo "Once you have downgraded the image, you must wait for keycloak to run through all the migrations and observe the 'Config of Keycloak done' message at the end."
  echo "Only then can you revert the keycloak image version back to existing the image."
  echo ""
  return 1
EOF
}

function migrate_to_custom_group_mapper {
    local opendistro_security_client_id=$( /opt/keycloak/bin/kcadm.sh get -r lagoon clients?clientId=lagoon-opendistro-security --config $CONFIG_PATH | jq -r '.[0]["id"]')
    local lagoon_opendistro_security_mappers=$( /opt/keycloak/bin/kcadm.sh get -r lagoon clients/$opendistro_security_client_id/protocol-mappers/models --config $CONFIG_PATH)
    local lagoon_opendistro_security_mapper_groups=$(echo $lagoon_opendistro_security_mappers | jq -r '.[] | select(.name=="groups") | .protocolMapper')
    if [ "$lagoon_opendistro_security_mapper_groups" == "lagoon-search-customprotocolmapper" ]; then
        echo "custom mapper already migrated"
        return 0
    fi

    echo Migrating "token mapper for search" to custom token mapper

    ################
    # Update Mapper
    ################

    local old_mapper_id=$(echo $lagoon_opendistro_security_mappers | jq -r '.[] | select(.name=="groups") | .id')
     /opt/keycloak/bin/kcadm.sh delete -r lagoon clients/$opendistro_security_client_id/protocol-mappers/models/$old_mapper_id --config $CONFIG_PATH
    echo '{"name":"groups","protocolMapper":"lagoon-search-customprotocolmapper","protocol":"openid-connect","config":{"id.token.claim":"true","access.token.claim":"true","userinfo.token.claim":"true","multivalued":"true","claim.name":"groups","jsonType.label":"String"}}' |  /opt/keycloak/bin/kcadm.sh create -r ${KEYCLOAK_REALM:-master} clients/$opendistro_security_client_id/protocol-mappers/models --config $CONFIG_PATH -f -

}


function add_retentionpolicy_permissions {
  local api_client_id=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients?clientId=api --config $CONFIG_PATH | jq -r '.[0]["id"]')
  local delete_retentionpolicy=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients/$api_client_id/authz/resource-server/permission?name=Delete+Retention+Policy --config $CONFIG_PATH)


  if [ "$delete_retentionpolicy" != "[ ]" ]; then
      echo "Retention policy permissions already configured"
      return 0
  fi

  echo adding permissions for retention policies

  echo Creating resource retention_policy
  echo '{"name":"retention_policy","displayName":"retention_policy","scopes":[{"name":"viewAll"},{"name":"add"},{"name":"delete"},{"name":"update"},{"name":"add:harbor:global"},{"name":"add:harbor:organization"},{"name":"add:harbor:project"},{"name":"add:history:global"},{"name":"add:history:organization"},{"name":"add:history:project"},{"name":"remove:harbor:global"},{"name":"remove:harbor:organization"},{"name":"remove:harbor:project"},{"name":"remove:history:global"},{"name":"remove:history:organization"},{"name":"remove:history:project"}],"attributes":{},"uris":[],"ownerManagedAccess":""}' | /opt/keycloak/bin/kcadm.sh create clients/$api_client_id/authz/resource-server/resource --config $CONFIG_PATH -r ${KEYCLOAK_REALM:-master} -f -

  # Create "View All Retention Policies" permission
  /opt/keycloak/bin/kcadm.sh create clients/$api_client_id/authz/resource-server/permission/scope --config $CONFIG_PATH -r lagoon -f - <<EOF
  {
    "name": "View All Retention Policies",
    "type": "scope",
    "logic": "POSITIVE",
    "decisionStrategy": "AFFIRMATIVE",
    "resources": ["retention_policy"],
    "scopes": ["viewAll"],
    "policies": ["[Lagoon] Users role for realm is Platform Viewer","[Lagoon] Users role for realm is Platform Owner"]
  }
EOF

  # Create "Add Retention Policy" permission
  /opt/keycloak/bin/kcadm.sh create clients/$api_client_id/authz/resource-server/permission/scope --config $CONFIG_PATH -r lagoon -f - <<EOF
  {
    "name": "Add Retention Policy",
    "type": "scope",
    "logic": "POSITIVE",
    "decisionStrategy": "UNANIMOUS",
    "resources": ["retention_policy"],
    "scopes": ["add","add:harbor:global","add:harbor:organization","add:harbor:project","add:history:global","add:history:organization","add:history:project"],
    "policies": ["[Lagoon] Users role for realm is Platform Owner"]
  }
EOF

  # Create "Update Retention Policy" permission
  /opt/keycloak/bin/kcadm.sh create clients/$api_client_id/authz/resource-server/permission/scope --config $CONFIG_PATH -r lagoon -f - <<EOF
  {
    "name": "Update Retention Policy",
    "type": "scope",
    "logic": "POSITIVE",
    "decisionStrategy": "UNANIMOUS",
    "resources": ["retention_policy"],
    "scopes": ["update"],
    "policies": ["[Lagoon] Users role for realm is Platform Owner"]
  }
EOF

  # Create "Delete Retention Policy" permission
  /opt/keycloak/bin/kcadm.sh create clients/$api_client_id/authz/resource-server/permission/scope --config $CONFIG_PATH -r lagoon -f - <<EOF
  {
    "name": "Delete Retention Policy",
    "type": "scope",
    "logic": "POSITIVE",
    "decisionStrategy": "UNANIMOUS",
    "resources": ["retention_policy"],
    "scopes": ["delete","remove:harbor:global","remove:harbor:organization","remove:harbor:project","remove:history:global","remove:history:organization","remove:history:project"],
    "policies": ["[Lagoon] Users role for realm is Platform Owner"]
  }
EOF
}

function environment_service_idling_state_permissions {
  local api_client_id=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients?clientId=api --config $CONFIG_PATH | jq -r '.[0]["id"]')
  local restart_services=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients/$api_client_id/authz/resource-server/permission?name=Restart+development+environment+services --config $CONFIG_PATH)

  if [ "$restart_services" != "[ ]" ]; then
      echo "Environment services permissions already configured"
      return 0
  fi

  echo Creating resource environment_state
  echo '{"name":"environment_state","displayName":"environment_state","scopes":[{"name":"restart:production"},{"name":"restart:development"},{"name":"idle:development"},{"name":"unidle:development"},{"name":"idle:production"},{"name":"unidle:production"},{"name":"forceScale:development"},{"name":"forceScale:production"}],"attributes":{},"uris":[],"ownerManagedAccess":""}' | /opt/keycloak/bin/kcadm.sh create clients/$api_client_id/authz/resource-server/resource --config $CONFIG_PATH -r ${KEYCLOAK_REALM:-master} -f -

  echo Create "Restart production environment services" permission
  /opt/keycloak/bin/kcadm.sh create clients/$api_client_id/authz/resource-server/permission/scope --config $CONFIG_PATH -r lagoon -f - <<EOF
  {
    "name": "Restart production environment services",
    "type": "scope",
    "logic": "POSITIVE",
    "decisionStrategy": "UNANIMOUS",
    "resources": ["environment_state"],
    "scopes": ["restart:production"],
    "policies": ["[Lagoon] User has access to project","[Lagoon] Users role for project is Maintainer"]
  }
EOF
  # Create "Restart development environment services" permission
  /opt/keycloak/bin/kcadm.sh create clients/$api_client_id/authz/resource-server/permission/scope --config $CONFIG_PATH -r lagoon -f - <<EOF
  {
    "name": "Restart development environment services",
    "type": "scope",
    "logic": "POSITIVE",
    "decisionStrategy": "UNANIMOUS",
    "resources": ["environment_state"],
    "scopes": ["restart:development"],
    "policies": ["[Lagoon] User has access to project","[Lagoon] Users role for project is Developer"]
  }
EOF
  # Create "Idle or Unidle development environment" permission
  /opt/keycloak/bin/kcadm.sh create clients/$api_client_id/authz/resource-server/permission/scope --config $CONFIG_PATH -r lagoon -f - <<EOF
  {
    "name": "Idle or Unidle development environment",
    "type": "scope",
    "logic": "POSITIVE",
    "decisionStrategy": "UNANIMOUS",
    "resources": ["environment_state"],
    "scopes": ["idle:development","unidle:development"],
    "policies": ["[Lagoon] User has access to project","[Lagoon] Users role for project is Developer"]
  }
EOF
  # Create "Idle or Unidle production environment" permission
  /opt/keycloak/bin/kcadm.sh create clients/$api_client_id/authz/resource-server/permission/scope --config $CONFIG_PATH -r lagoon -f - <<EOF
  {
    "name": "Idle or Unidle production environment",
    "type": "scope",
    "logic": "POSITIVE",
    "decisionStrategy": "UNANIMOUS",
    "resources": ["environment_state"],
    "scopes": ["idle:production","unidle:production"],
    "policies": ["[Lagoon] User has access to project","[Lagoon] Users role for project is Maintainer"]
  }
EOF
  # Create "Idle or Unidle production environment" permission
  /opt/keycloak/bin/kcadm.sh create clients/$api_client_id/authz/resource-server/permission/scope --config $CONFIG_PATH -r lagoon -f - <<EOF
  {
    "name": "Force scale environments",
    "type": "scope",
    "logic": "POSITIVE",
    "decisionStrategy": "AFFIRMATIVE",
    "resources": ["environment_state"],
    "scopes": ["forceScale:production","forceScale:development"],
    "policies": ["[Lagoon] Users role for realm is Platform Viewer","[Lagoon] Users role for realm is Platform Owner"]
  }
EOF
}

function add_org_keys {
  local api_client_id=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients?clientId=api --config $CONFIG_PATH | jq -r '.[0]["id"]')
  local manage_org_keys=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients/$api_client_id/authz/resource-server/permission?name=Manage+Organization+Keys --config $CONFIG_PATH)


  if [ "$manage_org_keys" != "[ ]" ]; then
      echo "Organization keys already configured"
      return 0
  fi

  echo adding permissions for organization keys

  # Add scopes to organization resource
  ORGANIZATION_RESOURCE_ID=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients/$CLIENT_ID/authz/resource-server/resource?name=organization --config $CONFIG_PATH | jq -r '.[0]["_id"]')
  /opt/keycloak/bin/kcadm.sh update clients/$CLIENT_ID/authz/resource-server/resource/$ORGANIZATION_RESOURCE_ID --config $CONFIG_PATH -r ${KEYCLOAK_REALM:-master} -s 'scopes=[{"name":"updateNotification"},{"name":"addUser"},{"name":"add"},{"name":"removeNotification"},{"name":"viewNotification"},{"name":"addOwner"},{"name":"updateOrganization"},{"name":"update"},{"name":"viewUser"},{"name":"viewAll"},{"name":"updateProject"},{"name":"delete"},{"name":"viewProject"},{"name":"addNotification"},{"name":"viewUsers"},{"name":"view"},{"name":"viewGroup"},{"name":"deleteProject"},{"name":"removeGroup"},{"name":"addViewer"},{"name":"addProject"},{"name":"addGroup"},{"name":"addEnvVar"},{"name":"deleteEnvVar"},{"name":"viewEnvVar"},{"name":"addKey"},{"name":"updateKey"},{"name":"deleteKey"}]'

  # Create "Manage Organization Keys" permission
  /opt/keycloak/bin/kcadm.sh create clients/$api_client_id/authz/resource-server/permission/scope --config $CONFIG_PATH -r lagoon -f - <<EOF
  {
    "name": "Manage Organization Keys",
    "type": "scope",
    "logic": "POSITIVE",
    "decisionStrategy": "AFFIRMATIVE",
    "resources": ["organization"],
    "scopes": ["addKey","updateKey","deleteKey"],
    "policies": ["[Lagoon] User is admin of organization","[Lagoon] User is owner of organization","[Lagoon] Users role for realm is Platform Organization Owner","[Lagoon] Users role for realm is Platform Owner"]
  }
EOF
}

function add_project_clone_permissions {
  local api_client_id=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients?clientId=api --config $CONFIG_PATH | jq -r '.[0]["id"]')
  local manage_project_clones=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients/$api_client_id/authz/resource-server/permission?name=Manage+Project+Clones --config $CONFIG_PATH)


  if [ "$manage_project_clones" != "[ ]" ]; then
      echo "Project clone permissions already configured"
      return 0
  fi

  echo adding permissions for project cloning

  ORGANIZATION_RESOURCE_ID=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients/$CLIENT_ID/authz/resource-server/resource?name=organization --config $CONFIG_PATH | jq -r '.[0]["_id"]')
  /opt/keycloak/bin/kcadm.sh update clients/$CLIENT_ID/authz/resource-server/resource/$ORGANIZATION_RESOURCE_ID --config $CONFIG_PATH -r ${KEYCLOAK_REALM:-master} -s 'scopes=[{"name":"updateNotification"},{"name":"addUser"},{"name":"add"},{"name":"removeNotification"},{"name":"viewNotification"},{"name":"addOwner"},{"name":"updateOrganization"},{"name":"update"},{"name":"viewUser"},{"name":"viewAll"},{"name":"updateProject"},{"name":"delete"},{"name":"viewProject"},{"name":"addNotification"},{"name":"viewUsers"},{"name":"view"},{"name":"viewGroup"},{"name":"deleteProject"},{"name":"removeGroup"},{"name":"addViewer"},{"name":"addProject"},{"name":"addGroup"},{"name":"addEnvVar"},{"name":"deleteEnvVar"},{"name":"viewEnvVar"},{"name":"addKey"},{"name":"updateKey"},{"name":"deleteKey"},{"name":"cloneProject:add"},{"name":"cloneProject:cancel"}]'

  # Create "Manage Project Clone" permission
  /opt/keycloak/bin/kcadm.sh create clients/$api_client_id/authz/resource-server/permission/scope --config $CONFIG_PATH -r lagoon -f - <<EOF
  {
    "name": "Manage Project Clones",
    "type": "scope",
    "logic": "POSITIVE",
    "decisionStrategy": "AFFIRMATIVE",
    "resources": ["organization"],
    "scopes": ["cloneProject:add","cloneProject:cancel"],
    "policies": ["[Lagoon] User is admin of organization","[Lagoon] User is owner of organization","[Lagoon] Users role for realm is Platform Organization Owner","[Lagoon] Users role for realm is Platform Owner"]
  }
EOF
}

function add_project_view_webhook_token_permission {
  local api_client_id=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients?clientId=api --config $CONFIG_PATH | jq -r '.[0]["id"]')
  local view_webhook_token=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients/$api_client_id/authz/resource-server/permission?name=View+Project+Webhook+Token --config $CONFIG_PATH)

  if [ "$view_webhook_token" != "[ ]" ]; then
      echo "Project webhook token permission already configured"
      return 0
  fi

  echo adding viewWebhookToken scope to project resource

  local project_resource_id=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients/$api_client_id/authz/resource-server/resource?name=project --config $CONFIG_PATH | jq -r '.[0]["_id"]')
  local project_scopes=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients/$api_client_id/authz/resource-server/resource/$project_resource_id --config $CONFIG_PATH | jq -c '[.scopes[] | {name: .name}] + [{name: "viewWebhookToken"}] | unique_by(.name)')
  /opt/keycloak/bin/kcadm.sh update clients/$api_client_id/authz/resource-server/resource/$project_resource_id --config $CONFIG_PATH -r lagoon -s "scopes=$project_scopes"

  # Create "View Project Webhook Token" permission, same requirements as project update
  /opt/keycloak/bin/kcadm.sh create clients/$api_client_id/authz/resource-server/permission/scope --config $CONFIG_PATH -r lagoon -f - <<EOF
  {
    "name": "View Project Webhook Token",
    "type": "scope",
    "logic": "POSITIVE",
    "decisionStrategy": "UNANIMOUS",
    "resources": ["project"],
    "scopes": ["viewWebhookToken"],
    "policies": ["[Lagoon] User has access to project","[Lagoon] Users role for project is Maintainer"]
  }
EOF
}

function add_organization_view_webhook_token_permission {
  local api_client_id=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients?clientId=api --config $CONFIG_PATH | jq -r '.[0]["id"]')
  local view_webhook_token=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients/$api_client_id/authz/resource-server/permission?name=View+Organization+Webhook+Token --config $CONFIG_PATH)

  if [ "$view_webhook_token" != "[ ]" ]; then
      echo "Organization webhook token permission already configured"
      return 0
  fi

  echo adding viewWebhookToken scope to organization resource

  local organization_resource_id=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients/$api_client_id/authz/resource-server/resource?name=organization --config $CONFIG_PATH | jq -r '.[0]["_id"]')
  local organization_scopes=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients/$api_client_id/authz/resource-server/resource/$organization_resource_id --config $CONFIG_PATH | jq -c '[.scopes[] | {name: .name}] + [{name: "viewWebhookToken"}] | unique_by(.name)')
  /opt/keycloak/bin/kcadm.sh update clients/$api_client_id/authz/resource-server/resource/$organization_resource_id --config $CONFIG_PATH -r lagoon -s "scopes=$organization_scopes"

  # Create "View Organization Webhook Token" permission, same requirements as organization view
  /opt/keycloak/bin/kcadm.sh create clients/$api_client_id/authz/resource-server/permission/scope --config $CONFIG_PATH -r lagoon -f - <<EOF
  {
    "name": "View Organization Webhook Token",
    "type": "scope",
    "logic": "POSITIVE",
    "decisionStrategy": "AFFIRMATIVE",
    "resources": ["organization"],
    "scopes": ["viewWebhookToken"],
    "policies": ["[Lagoon] User is admin of organization","[Lagoon] User is owner of organization","[Lagoon] Users role for realm is Platform Organization Owner","[Lagoon] Users role for realm is Platform Viewer","[Lagoon] Users role for realm is Platform Owner","[Lagoon] User is viewer of organization"]
  }
EOF
}

function split_openshift_view_token_permissions {
  local api_client_id=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients?clientId=api --config $CONFIG_PATH | jq -r '.[0]["id"]')
  local manage_openshift_id=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients/$api_client_id/authz/resource-server/permission?name=Manage+Openshift --config $CONFIG_PATH | jq -r '.[0]["id"] // empty')

  if [ -z "$manage_openshift_id" ]; then
      echo "Manage Openshift permission not found, skipping openshift view:token split"
      return 0
  fi

  local current_scopes=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients/$api_client_id/authz/resource-server/permission/scope/$manage_openshift_id/scopes --config $CONFIG_PATH)

  if echo "$current_scopes" | jq -e 'any(.[]; .name == "view:consoleUrl")' > /dev/null; then
      echo "Openshift view:consoleUrl and view:monitoringConfig permissions already configured"
      return 0
  fi

  echo adding view:consoleUrl and view:monitoringConfig scopes to openshift resource and removing view:token from Platform Owner

  local openshift_resource_id=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients/$api_client_id/authz/resource-server/resource?name=openshift --config $CONFIG_PATH | jq -r '.[0]["_id"]')
  local openshift_scopes=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients/$api_client_id/authz/resource-server/resource/$openshift_resource_id --config $CONFIG_PATH | jq -c '[.scopes[] | {name: .name}] + [{name: "view:consoleUrl"},{name: "view:monitoringConfig"}] | unique_by(.name)')
  /opt/keycloak/bin/kcadm.sh update clients/$api_client_id/authz/resource-server/resource/$openshift_resource_id --config $CONFIG_PATH -r lagoon -s "scopes=$openshift_scopes"

  # view:token is no longer granted to any role, only legacy tokens can view it
  /opt/keycloak/bin/kcadm.sh update clients/$api_client_id/authz/resource-server/permission/scope/$manage_openshift_id --config $CONFIG_PATH -r lagoon -f - <<EOF
  {
    "id": "$manage_openshift_id",
    "name": "Manage Openshift",
    "type": "scope",
    "logic": "POSITIVE",
    "decisionStrategy": "UNANIMOUS",
    "resources": ["openshift"],
    "scopes": ["delete","view:consoleUrl","view:monitoringConfig","update","add"],
    "policies": ["[Lagoon] Users role for realm is Platform Owner"]
  }
EOF
}

function remove_project_view_private_key_permission {
  local api_client_id=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients?clientId=api --config $CONFIG_PATH | jq -r '.[0]["id"]')
  local permission_id=$(/opt/keycloak/bin/kcadm.sh get -r lagoon clients/$api_client_id/authz/resource-server/permission?name=View+Project+Private+Key --config $CONFIG_PATH | jq -r '.[0]["id"] // empty')

  if [ -z "$permission_id" ]; then
      echo "Project viewPrivateKey permission already removed"
      return 0
  fi

  echo removing View Project Private Key permission, only legacy tokens can view project private keys

  /opt/keycloak/bin/kcadm.sh delete clients/$api_client_id/authz/resource-server/permission/$permission_id --config $CONFIG_PATH -r lagoon
}

##################
# Initialization #
##################

function add_api_audience_scope {
  local kcadm=/opt/keycloak/bin/kcadm.sh
  local realm=${KEYCLOAK_REALM:-master}
  local scope_id=$($kcadm get -r $realm client-scopes --config $CONFIG_PATH | jq -r '.[] | select(.name=="lagoon-api-audience") | .id')
  if [ -z "$scope_id" ]; then
    echo "Creating lagoon-api-audience client scope"
    $kcadm create client-scopes -r $realm --config $CONFIG_PATH -f - <<EOF
{"name":"lagoon-api-audience","description":"Adds the api client to the token audience so the api can introspect the token","protocol":"openid-connect","attributes":{"include.in.token.scope":"false","display.on.consent.screen":"false"}}
EOF
    scope_id=$($kcadm get -r $realm client-scopes --config $CONFIG_PATH | jq -r '.[] | select(.name=="lagoon-api-audience") | .id')
    $kcadm create client-scopes/$scope_id/protocol-mappers/models -r $realm --config $CONFIG_PATH -f - <<EOF
{"name":"api audience","protocol":"openid-connect","protocolMapper":"oidc-audience-mapper","consentRequired":false,"config":{"included.client.audience":"api","id.token.claim":"false","access.token.claim":"true","introspection.token.claim":"true","lightweight.claim":"false"}}
EOF
  fi
  for client in api auth-server lagoon-ui lagoon-cli lagoon-ui-oidc service-api lagoon-opensearch-sync lagoon-opendistro-security; do
    local client_uuid=$($kcadm get -r $realm clients?clientId=$client --config $CONFIG_PATH | jq -r '.[0].id // empty')
    if [ -n "$client_uuid" ]; then
      $kcadm update clients/$client_uuid/default-client-scopes/$scope_id -r $realm --config $CONFIG_PATH
    fi
  done
}

# Keycloak 26.8.2+ requires the kc-admin-api scope on tokens used against the Admin REST API
function add_admin_api_scope {
  local kcadm=/opt/keycloak/bin/kcadm.sh
  local realm=$1
  shift
  local scope_id=$($kcadm get -r $realm client-scopes --config $CONFIG_PATH | jq -r '.[] | select(.name=="kc-admin-api") | .id')
  if [ -z "$scope_id" ]; then
    echo "client scope kc-admin-api not found in realm $realm, skipping"
    return 0
  fi
  for client in "$@"; do
    local client_uuid=$($kcadm get -r $realm clients?clientId=$client --config $CONFIG_PATH | jq -r '.[0].id // empty')
    if [ -n "$client_uuid" ]; then
      $kcadm update clients/$client_uuid/default-client-scopes/$scope_id -r $realm --config $CONFIG_PATH
    fi
  done
}

function configure_keycloak {
    until is_keycloak_running; do
        echo Keycloak still not running, waiting 5 seconds
        sleep 5
    done

    CONFIG_PATH=/tmp/kcadm.config

    echo Keycloak is running, proceeding with configuration

    # attempt to log in with the admin-api client service account
    # this can fail the first time as the admin-api client might not exist because it is called by 'configure_admin_api_client'
    # it will then fall back to using the username and password to authenticate against keycloak
    # this has the same downside as the username/password problem in that if the user password or the admin-api client secret are ever rotated
    # then they will need to be changed in keycloak at the same time that the changes are applied when rotating them via lagoon if they are being changed
    # otherwise there is currently no way to change these without knowing the previous password or client secret
    if ! /opt/keycloak/bin/kcadm.sh config credentials --config $CONFIG_PATH --server http://localhost:8080/auth --realm master --client admin-api --secret ${KEYCLOAK_ADMIN_API_CLIENT_SECRET}
    then
      if ! /opt/keycloak/bin/kcadm.sh config credentials --config $CONFIG_PATH --server http://localhost:8080/auth --user $KEYCLOAK_USER --password $KEYCLOAK_PASSWORD --realm master
      then
        echo "Unable to log in to keycloak with client admin-api or keycloak admin username and password"
        echo "If you have rotated the admin-api secret, you will need to log in and update it manually"
        exit 1
      fi
    fi

    # must run before any admin api calls made with the admin-api service account
    add_admin_api_scope master admin-api

    # Sets the order of migrations, add new ones at the end.
    import_lagoon_realm
    configure_lagoon_realm
    configure_admin_email
    configure_smtp_settings
    configure_realm_settings
    configure_lagoon_redirect_uris
    configure_admin_api_client
    add_admin_api_scope master admin-api
    add_admin_api_scope lagoon api auth-server service-api lagoon-ui-oidc

    check_migrations_version
    migrate_to_custom_group_mapper
    #post 2.30.0+ migrations after this point
    add_retentionpolicy_permissions
    environment_service_idling_state_permissions
    add_org_keys
    add_project_clone_permissions
    add_project_view_webhook_token_permission
    add_organization_view_webhook_token_permission
    add_api_audience_scope
    split_openshift_view_token_permissions
    remove_project_view_private_key_permission

    # always run last
    sync_client_secrets

    echo "Config of Keycloak done."

    # signal config complete
    touch /tmp/keycloak-config-complete
}

configure_keycloak &
