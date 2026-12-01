# EC2 CD walkthrough

## Scope and current status

This work lives on `feat/ec2-cd`. It does not change `main`, Cloudflare hosting, DNS, or the
existing Neon production database. The current public site stores its data in Neon, not in Docker on
this laptop. Deploying the application to EC2 does not transfer those records.

The pipeline uses an existing Linux x86-64 EC2 instance and its SSM agent. No SSH port, long-lived
AWS access key, new EC2 instance, or replacement of the existing proxy is needed. The target's
actual instance and EBS volume are recorded in the deployment evidence after verification.

## 1. Inspect the target before installing

Record the AWS account, region, instance ID, architecture, OS, available RAM/disk, existing Docker
stacks, listening ports, and HTTPS proxy. Confirm the existing SSM agent is online. SSM shell
commands run with administrator access, so restrict who can update the deployment branch and GitHub
environment. Inventory shared applications before adding this isolated stack.

On the instance, inspect without changing services:

```sh
uname -m
df -h
docker ps
docker compose version
ss -lnt
```

Install Docker Engine and Compose using the OS-specific official instructions if missing. Compose
must support `!reset` (use 2.24.4 or newer). This overlay removes the database port mapping;
PostgreSQL is reachable only inside the Compose network. Do not expose port 5432 to the Internet.

## 2. Establish the permanent data location

Use one fixed Docker volume: `whenkin_ec2_postgres_data`. It mounts inside PostgreSQL at
`/var/lib/postgresql/data`. It is declared **external** to Compose, so release directories and
Compose project naming cannot silently change the selected volume.

For a new, empty staging deployment, create it once:

```sh
docker volume create whenkin_ec2_postgres_data
docker volume inspect whenkin_ec2_postgres_data
docker info --format '{{.DockerRootDir}}'
```

The deploy script refuses to proceed if that volume is absent; it never creates a replacement.
`docker volume inspect` reports its real `Mountpoint`; do not assume Docker always uses
`/var/lib/docker`. Record that path together with the EC2 instance ID and backing EBS volume ID. For
an existing database, first identify its volume and plan the transfer; do not initialize a new
volume and assume the old data moved.

An external Docker volume survives container replacement and `docker compose down --volumes`. It can
still be deleted by explicit volume deletion or lost with the underlying disk. Use durable EBS
storage, verify its mount and `DeleteOnTermination=false`, and keep encrypted off-instance backups.
A named volume is not an EBS snapshot or an automatic backup.

If Docker data resides on the instance's root EBS disk, that is the disk whose lifecycle matters. Do
not move Docker's data root on an occupied server as part of an ordinary application deployment.
Record and verify the storage arrangement before declaring it production-ready.

## 3. Prepare the server-owned configuration

Choose an unused application port and a dedicated directory, for example `/opt/whenkin`. Create it
with access restricted to administrators. Releases must not contain credentials.

```text
/opt/whenkin/
├── shared/runtime.env       Server-owned credentials and public-origin settings; mode 600
├── releases/<commit-sha>/   Image archive, Compose files, and deployment script
├── backups/                Private pre-migration dumps; also copy off the instance
├── current-image           Last successful image tag
├── storage-volume.json     Recorded Docker volume name, creation time, and physical path
└── deploy.lock             Prevents concurrent server deployments
```

Create `shared/runtime.env` on the server with mode `600` and a unique, strong password:

```dotenv
DB_PASSWORD=REPLACE_WITH_A_UNIQUE_STRONG_PASSWORD
APP_PORT=3100
PUBLIC_ORIGIN=http://127.0.0.1:3100
TRUST_PROXY=false
```

Use `TRUST_PROXY=true` only behind an inspected, trusted proxy which overwrites forwarded headers.
For direct local HTTP testing use `false` and the matching HTTP origin. Existing PostgreSQL data
keeps its original password; changing this file does not rotate that database role's password.

The staging application listens on EC2 loopback at the chosen port. Use an SSM port-forwarding
session to view it locally. A later public cutover needs a confirmed hostname and inspected HTTPS
ingress; CD does not replace the existing proxy. Keep the public Cloudflare site unchanged while
validating EC2 staging. A Docker-hosted proxy needs shared network access to the application; its
own `127.0.0.1` is not the EC2 host's loopback interface.

With the AWS Session Manager plugin installed and your own authorized AWS profile, open a tunnel:

```sh
aws ssm start-session --target "$EC2_INSTANCE_ID" --region "$AWS_REGION" \
  --document-name AWS-StartPortForwardingSession \
  --parameters '{"portNumber":["3100"],"localPortNumber":["3100"]}'
```

Then visit `http://127.0.0.1:3100`. The browser address is local, but requests travel through SSM to
the application and database on EC2. Keep the tunnel open while viewing; reopening it does not
recreate or reset the server's database. An administrator needs Session Manager access separately
from the GitHub CD role, which deliberately cannot start interactive sessions.

## 4. Configure GitHub once

Create a GitHub Actions environment named `ec2`. Restrict its deployment branch to `feat/ec2-cd` and
use required reviewers if available on the repository's plan. Add these environment variables:

| Variable              | Purpose                                             |
| --------------------- | --------------------------------------------------- |
| `AWS_REGION`          | The selected instance's AWS region                  |
| `AWS_DEPLOY_ROLE_ARN` | GitHub OIDC deployment role                         |
| `EC2_INSTANCE_ID`     | Only the inspected, selected EC2 instance           |
| `ARTIFACT_BUCKET`     | Existing private, encrypted release-transfer bucket |
| `DEPLOY_ROOT`         | Persistent directory, for example `/opt/whenkin`    |

Create an IAM role whose trust policy requires audience `sts.amazonaws.com` and the exact GitHub
subject for this repository's `ec2` environment. GitHub may include immutable owner/repository IDs
in that subject; verify the actual value rather than assuming the name-only form. Do not use a
wildcard to work around a mismatch. It can send `AWS-RunShellScript` commands only to the selected
instance, read command results, and read/write/delete only `whenkin/releases/*` in the chosen
bucket. SSM result retrieval requires a wildcard resource; it does not permit commands on other
instances. The existing EC2 role is unchanged.

GitHub obtains short-lived AWS credentials through OIDC. The runtime database password remains only
on the server. The controller uploads the tested release to the private bucket and passes a
15-minute download URL to SSM, without printing it in build logs. SSM/CloudTrail administrators may
see the short-lived artifact URL; it contains application code and no database credentials or data.
The object is removed after a confirmed terminal deployment result. Interrupted commands may leave
an object behind; review stale objects under the release prefix without deleting other bucket data.

After the server, storage, identity role, and environment rules are verified, set repository
variable `EC2_CD_ENABLED=true`. Until then, pushes build and test the release but skip the remote
deployment job. This prevents an unconfigured branch from attempting to deploy to an unknown host.

## 5. Follow one release through the pipeline

Push a reviewed change to `feat/ec2-cd`. `.github/workflows/ec2-cd.yml` performs:

1. Install pinned dependencies; run formatting, line-length, TypeScript, and unit checks.
2. Build a Linux x86 Docker image tagged with the exact Git commit SHA.
3. Upload that image and deployment files as a seven-day GitHub artifact, without runtime secrets.
4. After the `ec2` environment gate, use OIDC, private S3 transfer, checksum verification, and SSM
   to copy the artifact to its commit-specific EC2 release directory.
5. Take a server deployment lock, verify configuration, and require the fixed external data volume.
6. Load the tested image and wait for PostgreSQL readiness.
7. Dump the database and validate the dump archive before applying pending migrations.
8. Replace only the application container and verify database readiness through the API.
9. Record the successful image tag and print the volume name, physical path, and backup location.

Failed migrations stop deployment. Failed application startup attempts to restore the last working
application image, without rolling back database changes. This requires backward-compatible schema
migrations; automatic code rollback cannot make an incompatible schema safe. The current single
instance update may briefly interrupt requests; this is not a zero-downtime deployment system.

The existing check workflow continues independently. `main` remains on its present hosting path;
this branch's CD never deploys to Cloudflare or runs production cleanup.

## 6. Verify persistence and rehearse recovery

On isolated staging data, create an event and response, record their IDs, recreate the application
and PostgreSQL containers, and fetch those same IDs again. Confirm that both database containers
mount the same external volume. Do not delete or recreate that volume during this check.

Regularly restore a private dump into a separate verification database and compare table counts. The
deployment script checks that a dump archive is readable; that alone is not a restore drill. Local
dumps on the same EBS disk do not protect against disk or instance loss. Arrange off-instance
encrypted backup upload and retention before production cutover; CD does not invent an S3 bucket.

For manual redeployment of an existing release on the server:

```sh
export DEPLOY_ROOT=/opt/whenkin
export RELEASE_SHA=THE_FULL_40_CHARACTER_COMMIT_SHA
bash "$DEPLOY_ROOT/releases/$RELEASE_SHA/infra/ec2-deploy.sh"
```

Keep the previous image, Compose files, and backup. Review migration compatibility before choosing a
rollback version. Never automatically restore an old dump over live user edits.

## 7. Move production data only as a separate, verified cutover

EC2 staging initially has its own database. Importing Neon data requires a verified backup/restore,
PostgreSQL-version compatibility, row-count checks, and a final write freeze or synchronization
plan. Do not allow two independent databases to accept production edits under different hostnames.
Confirm the restore and hostname routing before changing DNS or retiring the existing deployment.

## References

- [Docker volumes](https://docs.docker.com/reference/compose-file/volumes/)
- GitHub deployment environments:
  <https://docs.github.com/en/actions/concepts/workflows-and-actions/deployment-environments>
- EBS retention:
  <https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/preserving-volumes-on-termination.html>
