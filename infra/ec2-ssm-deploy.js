/** Transfer a tested release through private S3 storage and deploy over the existing SSM agent. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, mkdtempSync, writeFileSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';

/**
 * Execute the installed AWS CLI with its current temporary credentials.
 * @returns Parsed JSON, or text for commands such as presign; service failures throw.
 */
function aws(args, json = true) {
  const output = execFileSync('aws', [...args, '--no-cli-pager'], {
    encoding: 'utf8',
    env: { ...process.env, AWS_CLI_OUTPUT_ENCODING: 'UTF-8' },
    maxBuffer: 2 * 1024 * 1024,
    timeout: 120000,
  }).trim();
  return json ? JSON.parse(output) : output;
}

const sha = process.env.RELEASE_SHA;
const instance = process.env.EC2_INSTANCE_ID;
const bucket = process.env.ARTIFACT_BUCKET;
const root = process.env.DEPLOY_ROOT;
if (
  !/^[0-9a-f]{40}$/.test(sha || '') ||
  !/^i-[0-9a-f]+$/.test(instance || '') ||
  !/^[a-z0-9][a-z0-9.-]+$/.test(bucket || '') ||
  !/^\/[a-zA-Z0-9/_-]+$/.test(root || '') ||
  /^\/+$/u.test(root)
) {
  throw new Error('Set a valid release SHA, EC2 instance, artifact bucket, and deployment root.');
}
const archive = resolve(process.argv[2] || 'ec2-release.tar.gz');
const hash = createHash('sha256');
for await (const chunk of createReadStream(archive)) {
  hash.update(chunk);
}
const checksum = hash.digest('hex');
const object = `whenkin/releases/${sha}-${Date.now()}.tar.gz`;
const location = `s3://${bucket}/${object}`;
aws(['s3', 'cp', archive, location, '--sse', 'AES256', '--only-show-errors'], false);
const download = aws(['s3', 'presign', location, '--expires-in', '900'], false);
const release = `${root}/releases/${sha}`;
const commands = [
  'set -eu',
  'umask 077',
  `mkdir -p '${release}'`,
  `curl --fail --silent --show-error '${download}' -o '${release}/release.tar.gz'`,
  `echo '${checksum}  ${release}/release.tar.gz' | sha256sum --check --status`,
  `tar -xzf '${release}/release.tar.gz' --no-same-owner -C '${release}'`,
  `DEPLOY_ROOT='${root}' RELEASE_SHA='${sha}' bash '${release}/infra/ec2-deploy.sh'`,
];
// Keep the short-lived artifact URL out of process arguments and normal build logs.
const temporary = mkdtempSync(join(tmpdir(), 'whenkin-ssm-'));
const request = join(temporary, 'request.json');
let commandId;
try {
  writeFileSync(
    request,
    JSON.stringify({
      DocumentName: 'AWS-RunShellScript',
      InstanceIds: [instance],
      Comment: `Whenkin release ${sha}`,
      Parameters: { commands, executionTimeout: ['900'] },
    }),
    { mode: 0o600 },
  );
  commandId = aws(['ssm', 'send-command', '--cli-input-json', `file://${request}`]).Command
    .CommandId;
} finally {
  rmSync(request, { force: true });
  rmdirSync(temporary);
}
console.log(`SSM deployment command: ${commandId}`);
let finished = false;
try {
  for (let attempt = 0; attempt < 210; attempt++) {
    await setTimeout(5000);
    let result;
    try {
      result = aws([
        'ssm',
        'get-command-invocation',
        '--command-id',
        commandId,
        '--instance-id',
        instance,
      ]);
    } catch (error) {
      // SSM can briefly acknowledge a command before its per-instance result exists.
      if (String(error.stderr).includes('InvocationDoesNotExist')) {
        continue;
      }
      throw error;
    }
    if (['Pending', 'InProgress', 'Delayed'].includes(result.Status)) {
      continue;
    }
    finished = true;
    console.log(result.StandardOutputContent);
    if (result.Status !== 'Success') {
      console.error(result.StandardErrorContent);
      throw new Error(`EC2 deployment ended with ${result.Status}.`);
    }
    console.log(`Verified EC2 release ${sha}.`);
    break;
  }
  if (!finished) {
    throw new Error('SSM result timed out; inspect the command before retrying.');
  }
} finally {
  // Never remove an artifact while an unconfirmed remote command might still need it.
  if (finished) {
    aws(['s3', 'rm', location, '--only-show-errors'], false);
  }
}
