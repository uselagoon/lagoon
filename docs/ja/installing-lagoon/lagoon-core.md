# Lagoon Coreのインストール

## Helmチャートのインストール { #install-the-helm-chart }

1. Lagoon ChartsリポジトリをHelmリポジトリに追加します:

    ```bash title="Lagoon Chartsリポジトリの追加"
    helm repo add lagoon https://uselagoon.github.io/lagoon-charts/
    ```

2. 作成する設定ファイルのディレクトリを作成し、バージョン管理されていることを確認します。`values.yml`ファイルを参照するコマンドでこのパスを参照してください。
3. 作成したディレクトリに`values.yml`を作成します。このファイルで、Lagoonをどのように構成するかを宣言します。必須の設定とオプションの設定があります。参考になる例は[こちら](https://github.com/uselagoon/lagoon-charts/blob/main/charts/lagoon-core/ci/linter-values.yaml)にあります。ヒント:
   1. エンドポイントURL(`lagoonAPIURL`、`keycloakFrontEndURL`、`lagoonUIURL`など)を、プレースホルダー(例: `api.example.com`)からあなたのエンドポイントに更新します。
   2. 必要に応じて、`lagoonSeedUsername`、`lagoonSeedPassword`、`lagoonSeedOrganization`を設定することで、初期ユーザー(「シードユーザー」)および/または組織(「シード組織」)をインストール時に自動的に作成できます。例:

   ```yaml title="初期ユーザーと組織の設定"
   lagoonSeedUsername: test@example.com
   lagoonSeedPassword: password
   lagoonSeedOrganization: example-org
   ```

4. 次に、`values.yml`を指定して`helm upgrade --install`コマンドを実行します。以下のようになります:

    ```bash title="values.ymlを使用してHelmをアップグレード"
    helm upgrade --install --create-namespace --namespace lagoon-core -f values.yml lagoon-core lagoon/lagoon-core`
    ```

5. Lagoon Coreがインストールされました！

!!! Warning "警告"
    時々、Docker Hubのプル制限に遭遇します。これが続く場合は、私たちのイメージを他の場所に移動することを検討しています。

## Keycloak を構成する { #configure-keycloak }

Keycloak の `values.yml` で定義した URL で Keycloak ダッシュボードにアクセスします。

1. 「管理コンソール」をクリックします
2. ユーザー名: `admin`
3. パスワード: `lagoon-core-keycloak` シークレット、キー値 `KEYCLOAK_ADMIN_PASSWORD` を使用します
4. 次のようにシークレットを取得します:
```bash title="シークレットを取得"
kubectl -n lagoon-core get secret lagoon-core-keycloak -o jsonpath="{.data.KEYCLOAK_ADMIN_PASSWORD}" | base64 --decode
```
5. 右上の **ユーザー** をクリックします。

    1. **アカウントの管理** に移動します。

    2. 作成した管理者アカウントの **メール** を追加します。

    3. 保存します。

6. **Realm Lagoon** -> **Realm Settings** -> **Email** に移動します。

    1. Keycloak のメール サーバーを設定し、「Test connection」ボタンで接続をテストします。

7. **Realm Lagoon** -> **Realm Settings** -> **Login** に移動します。

    1. 「Forgot Password」を有効にします。

    2. 保存します。


## UIにログインする { #log-in-to-the-ui }

これで、`values.yml`の`lagoonUIURL`で定義したURLでLagoon UIにアクセスできるはずです。
上記の手順でシードユーザーを設定した場合は、その認証情報を使用してログインできます。
たとえば、次のように設定した場合:

   ```yaml
   lagoonSeedUsername: test@example.com
   lagoonSeedPassword: password
   ```

ユーザー名「test@example.com」とパスワード「password」でログインできます。
それ以外の場合、ユーザーは[GraphQL API](../interacting/graphql-queries.md)を直接操作するか、[Lagoon CLI](lagoon-cli.md)を使用して作成できます。
