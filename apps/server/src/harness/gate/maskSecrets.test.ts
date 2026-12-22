import { assert, describe, it } from "@effect/vitest";

import { maskSecrets, maskTokens } from "./maskSecrets.ts";

// Every secret below is made of these pieces, so one look tells whether any part of it is left.
const LEAK = /hunter|ter2|tr0ub|corr3ct|zq9/u;

const masked = (text: string) => {
  const result = maskSecrets(text, "command");
  assert.notMatch(result, LEAK, text);
  assert.strictEqual(maskSecrets(result, "command"), result, `masking twice changes ${text}`);
  return result;
};

describe("maskSecrets", () => {
  it("masks values by the name in front of them", () => {
    for (const command of [
      "PGPASSWORD=hunter2 psql -h db1 app",
      "export STRIPE_WEBHOOK_SECRET='hun ter2 hunter'",
      'env MY_APIKEY="tr0ub\\"4dor" ./deploy.sh',
      "DB_PWD=hunter2; ssh web1 uptime",
      "SESSION_COOKIE=$(echo hunter2 | base64) ssh web1 uptime",
      'REFRESH_TOKEN="$(printf "%s" "hun ter2")" ssh web1',
      "TOKEN=`echo hunter2` ssh web1",
      "TOKEN=hun\\ ter2 ssh web1",
      "TOKEN=hun'ter2'\"hunter\" ssh web1",
      "docker run -e 'DB_PASS=hun ter2' app",
      'ansible all -a "DEPLOY_KEY=hunter2 run"',
      "setenv SMTP_PASSWORD hunter2",
      "set -gx NPM_TOKEN hunter2",
      "aws configure set aws_secret_access_key hunter2/zq9 --profile prod",
      "npm config set //registry.npmjs.org/:_authToken hunter2",
      "redis-cli config set requirepass hunter2",
      "php -r \"define('DB_PASSWORD', 'hunter2');\"",
      'node -e \'process.env["API_TOKEN"] = "hunter2"\'',
      'node -e \'h.set("X-Api-Key", "hunter2")\'',
      "rabbitmqctl change_password bob hunter2",
      'curl -d "user=bob&password=hunter2&x=tr0ub" https://a.example.com/login',
      "curl 'https://a.example.com/x?access_token=hunter2'",
      "ruby -e 'conn(password: %q(hunter2))'",
      "node -e 'connect({ password: `hun ter2` })'",
      "ssh web1 -- MY_PASS\\=hunter2 run",
      "PASS''WORD=hunter2 run",
      `mysql -e "insert into users (email, password) values ('bob', 'hunter2')"`,
      "curl -d '<w:Password kind=\"x\">hunter2</w:Password>' https://a.example.com",
    ])
      masked(command);
  });

  it("masks option values, with a space, an equals sign or a line break before them", () => {
    for (const command of [
      "vendor-cli login --client-secret hunter2",
      "vendor-cli --auth-token=hunter2 deploy",
      "vendor-cli --passphrase 'hun ter2' deploy",
      "vendor-cli --passphrase='hun ter2' deploy",
      "vendor-cli --Admin-Password \\\n  hunter2 deploy",
      "vendor-cli --db-password -hunter2 deploy",
      "openssl enc -aes-256-cbc -pass pass:hunter2 -in a",
      "openssl enc -aes-256-cbc -k hunter2 -in a",
      "wget --http-user=bob --http-password=hunter2 https://a.example.com",
      "plink -ssh -pw hunter2 bob@web1",
    ])
      masked(command);
  });

  it("masks headers, JSON keys and cookies", () => {
    for (const command of [
      'curl -H "Authorization: Bearer hunter2.tr0ub.zq9" https://a.example.com',
      "curl -H 'authorization:Basic aHVudGVyMg-zq9' https://a.example.com",
      'curl -H "X-Goog-Api-Key: hunter2" https://a.example.com',
      "curl --header='Private-Token: hunter2' https://a.example.com",
      "curl -H 'Cookie: sid=hunter2; theme=zq9' https://a.example.com",
      "curl -b 'sid=hunter2' https://a.example.com",
      "http POST a.example.com Authorization:'Bearer hunter2'",
      `curl -d '{"user":"bob","client_secret":"hun\\"ter2","n":1}' https://a.example.com`,
      'curl -d "{\\"user\\":\\"bob\\",\\"apiKey\\":\\"hun ter2\\"}" https://a.example.com',
      `curl -d '{"auth": {"pin": "hunter2"}}' https://a.example.com`,
      `curl -d '{"password":\n  "hunter2"}' https://a.example.com`,
      "curl -H 'X-Custom: Bearer hunter2' https://a.example.com",
    ])
      masked(command);
    assert.include(
      masked(`curl -d '{"token":"hunter2","name":"bob"}' https://a.example.com`),
      '"name":"bob"',
    );
  });

  it("masks sign-ins inside addresses", () => {
    for (const command of [
      "psql postgres://bob:hunter2@db1/app",
      "psql 'postgresql://bob:hun@ter2@db1/app'",
      "psql 'postgresql://bob:tr0ub/hunter@db1/app'",
      "git clone https://hunter2@git.example.com/a/b.git",
      "redis-cli -u redis://:hunter2@cache1:6379/0",
      "rsync -a bob:hunter2@web1::module .",
      "curl bob:hunter2@a.example.com",
    ])
      masked(command);
    assert.include(masked("psql postgres://bob:hunter2@db1/app"), "@db1/app");
    assert.strictEqual(
      masked("curl https://a.example.com:8443/x?to=1"),
      "curl https://a.example.com:8443/x?to=1",
    );
  });

  it("masks the short options that carry a password", () => {
    for (const command of [
      "curl -u bob:hunter2 https://a.example.com",
      "curl -su 'bob:hun ter2' https://a.example.com",
      'curl -u"bob:hunter2" https://a.example.com',
      'curl -u "$USER":hunter2 https://a.example.com',
      "curl --proxy-user bob:hunter2 https://a.example.com",
      "mysql -uroot -phunter2 app",
      "mysqldump -h db1 -u root -p'hun ter2' app",
      "sudo /usr/local/bin/mysql -phunter2 -e 'select 1'",
      "docker exec db mariadb-dump -uroot -phunter2 app",
      "sshpass -phunter2 ssh web1",
      "sshpass -p hunter2 ssh web1",
      "docker login -u bob -p hunter2 r.example.com",
      "mongosh --host db1 -u bob -p hunter2",
      "redis-cli -h cache1 -a hunter2 ping",
      "ldapsearch -D cn=bob -w hunter2 -x",
      "lftp -u bob,hunter2 ftp://a.example.com",
      "smbclient //nas/x -U bob%hunter2",
      "htpasswd -cb .ht bob hunter2",
      "7z x -phunter2 a.7z",
      "unzip -P hunter2 a.zip",
    ])
      masked(command);
    const kept = masked("mkdir -p a/b && ssh -p 2222 web1 && docker run -p 80:80 app");
    assert.strictEqual(kept, "mkdir -p a/b && ssh -p 2222 web1 && docker run -p 80:80 app");
  });

  it("masks what is typed into a sign-in", () => {
    for (const command of [
      "docker login -u bob --password-stdin r.example.com <<< hunter2",
      "gh auth login --with-token <<<'hun ter2'",
      "echo hunter2 | docker login -u bob --password-stdin r.example.com",
      "printf '%s\\n' 'hun ter2' | sudo -S systemctl restart x",
      "echo 'root:hunter2' | sudo chpasswd",
      "echo hunter2 > ~/.pgpass",
      "mysql --defaults-extra-file=<(echo hunter2) app",
      "gh auth login --with-token <<EOF\nhunter2\nEOF",
      "cat > /tmp/credentials.txt <<'END'\nbob\nhunter2\nEND\nssh web1 uptime",
      "gh secret set DEPLOY --body hunter2",
      "fly secrets set SENTRY=hunter2",
      "vault kv put secret/app value=hunter2",
      "kubectl create secret generic app --from-literal=pin=hunter2",
      "heroku config:set SENTRY=hunter2",
    ])
      masked(command);
  });

  it("reads the command inside another command, a heredoc or a comment's stray quote", () => {
    for (const command of [
      'ssh web1 "mysql -uroot -phunter2 app"',
      `ssh web1 "mysql -uroot -p\\"hun ter2\\" app"`,
      `bash -c 'ssh web1 "mysql -phunter2 app"'`,
      "x=$(mysql -phunter2 -e 'select 1')",
      "ssh web1 <<EOF\nmysql -uroot -phunter2 app\nEOF",
      "cat > .env <<EOF\nDB_USER=bob\nDB_PASSWORD=hun ter2\nEOF",
      "cat > app.ini <<EOF\npassword = hun ter2\nEOF",
      "cat > app.yml <<EOF\npassword:\n  hunter2\nEOF",
      "# don't stop\nmysql -p'hun ter2' app",
      `mysql -h db1 -e "ALTER USER 'bob' IDENTIFIED BY 'hun ter2'"`,
      `psql -c "CREATE ROLE bob LOGIN PASSWORD 'hun ter2'"`,
      "ssh web1 $'mysql -p\\'hun ter2\\' app'",
    ])
      masked(command);
    const body = masked("cat > .env <<EOF\nDB_USER=bob\nDB_PASSWORD=hunter2\nAPP=shop\nEOF");
    assert.include(body, "DB_USER=bob");
    assert.include(body, "APP=shop");
  });

  it("masks a known token shape and a private key wherever they stand", () => {
    const shapes = [
      `ghp_${"a1B2".repeat(9)}`,
      `github_pat_${"a1B2".repeat(10)}`,
      `glpat-${"a1B2".repeat(5)}`,
      `xoxb-${"12345678-".repeat(3)}abc`,
      `sk_live_${"a1B2".repeat(6)}`,
      `sk-ant-api03-${"a1B2".repeat(8)}`,
      `AKIA${"ABCD1234".repeat(2)}`,
      `AIza${"a1B2c".repeat(7)}`,
      `eyJ${"hbGciOi".repeat(3)}.eyJ${"zdWIiOi".repeat(3)}.${"a1B2".repeat(6)}`,
      "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNz\nzq9\n-----END OPENSSH PRIVATE KEY-----",
      "-----BEGIN RSA PRIVATE KEY-----\nb3BlbnNz\nzq9 cut off here",
    ];
    for (const shape of shapes) {
      for (const text of [`run ${shape}`, `see ${shape} there`]) {
        assert.notInclude(maskSecrets(text, "command"), shape, shape);
        assert.notInclude(maskSecrets(text, "prose"), shape, shape);
        assert.notInclude(maskTokens(text), shape, shape);
      }
    }
  });

  it("leaves a command without a secret as it is", () => {
    for (const command of [
      "ssh forge@web1 'tail -n 20 app.log'",
      "git push origin feature/INVR-595-gaps",
      "rsync -a --delete build/ web1:/srv/app",
      "sudo -u www-data php artisan migrate --force",
      "git commit -m 'fix(auth): the form keeps its value'",
      "for h in web1 web2; do ssh $h uptime; done",
      "rm -rf ../other && gh pr merge 12 --squash",
      "ssh -i ~/.ssh/deploy_key web1 'systemctl restart php-fpm'",
      "sshpass -e ssh web1 uptime",
    ])
      assert.strictEqual(maskSecrets(command, "command"), command);
  });

  it("keeps a reason readable and masks a secret in it", () => {
    for (const reason of [
      "The owner's token expired, ask again.",
      "PUSH GUARD: this push has no smoke PASS that matches its content.",
      "It stays in the project, its worktrees and temp folders.",
      "timeout",
    ])
      assert.strictEqual(maskSecrets(reason, "prose"), reason);
    for (const reason of [
      "don't use password hunter2 here",
      "wrong token: hunter2",
      "use mysql -phunter2 on the other host",
      "it's https://bob:hunter2@a.example.com",
    ])
      assert.notMatch(maskSecrets(reason, "prose"), LEAK, reason);
  });

  // Nothing is timed: a rule that slows down with the square of the length runs into the test's time limit.
  it("gets through long input", () => {
    for (const long of [
      "pass".repeat(50_000),
      `echo ${"'".repeat(100_001)}`,
      `echo ${"$(".repeat(50_000)}`,
      `echo ${'"\\'.repeat(50_000)}`,
      `cat <<E\n${"password x\n".repeat(10_000)}`,
      "a:".repeat(50_000),
      "://".repeat(50_000),
      "-----BEGIN PRIVATE KEY-----".repeat(5_000),
      "eyJaaaaaaaaaaaa.".repeat(10_000),
    ]) {
      maskSecrets(long, "command");
      maskSecrets(long, "prose");
      maskTokens(long);
    }
  });
});
