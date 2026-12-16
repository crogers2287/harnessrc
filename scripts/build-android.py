#!/usr/bin/env python3
"""Build a privately signed Android APK. Signing material never enters the repository."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess

root = Path(__file__).resolve().parent.parent
parser = argparse.ArgumentParser()
parser.add_argument('--publish', type=Path, nargs='?', const=Path.home() / '.local/state/relay',
                    help='Gateway data directory (default ~/.local/state/relay); publish the APK to <dir>/android '
                         'for authenticated download and in-app updates')
parser.add_argument('--android-dir', type=Path,
                    help='Exact publish directory, when the gateway config sets androidDir')
args = parser.parse_args()
gradle_file = root / 'apps/android/app/build.gradle.kts'
target = None
published_code = 0
if args.publish or args.android_dir:
    target = (args.android_dir or args.publish / 'android').expanduser()
    if (target / 'release.json').exists():
        published_code = int(json.loads((target / 'release.json').read_text()).get('versionCode') or 0)
    gradle = gradle_file.read_text()
    current = int(re.search(r'versionCode = (\d+)', gradle).group(1))
    if current <= published_code:
        # Installed apps never downgrade, so each published build must carry a higher versionCode.
        gradle_file.write_text(re.sub(r'versionCode = \d+', f'versionCode = {published_code + 1}', gradle, count=1))
        print(f'Bumped versionCode {current} -> {published_code + 1} in {gradle_file} (commit it)')
signing = Path.home() / '.local/share/relay/android-signing'
signing.mkdir(parents=True, exist_ok=True, mode=0o700)
password = signing / 'store-password'
keystore = signing / 'release.jks'
if not password.exists():
    fd = os.open(password, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as stream:
        stream.write(secrets.token_urlsafe(48))
if not keystore.exists():
    subprocess.run(['keytool', '-genkeypair', '-keystore', str(keystore), '-storepass:file', str(password),
                    '-keypass:file', str(password), '-alias', 'relay', '-keyalg', 'RSA', '-keysize', '3072',
                    '-validity', '10000', '-dname', 'CN=Relay Private Android,OU=Self hosted'], check=True)
    keystore.chmod(0o600)
env = dict(os.environ, RELAY_ANDROID_STORE_FILE=str(keystore), RELAY_ANDROID_STORE_PASSWORD=password.read_text().strip())
# Bundle only the declarative artifact renderer; navigation/editor remain Kotlin/Compose.
subprocess.run(['npm', 'run', 'build'], cwd=root, check=True)
rich_assets = root / 'apps/android/app/src/main/assets/rich'
if rich_assets.exists():
    shutil.rmtree(rich_assets)
rich_assets.mkdir(parents=True)
shutil.copyfile(root / 'apps/web/dist/rich.html', rich_assets / 'rich.html')
shutil.copytree(root / 'apps/web/dist/assets', rich_assets / 'assets')
subprocess.run([str(root / 'apps/android/gradlew'), '-p', str(root / 'apps/android'), ':app:assembleRelease'], env=env, check=True)
apk = root / 'apps/android/app/build/outputs/apk/release/app-release.apk'
metadata = json.loads((apk.parent / 'output-metadata.json').read_text())
element = metadata['elements'][0]
manifest = {'version': element['versionName'], 'versionCode': int(element['versionCode']),
            'sha256': hashlib.sha256(apk.read_bytes()).hexdigest()}
print(json.dumps({'apk': str(apk), **manifest}))
if target:
    if manifest['versionCode'] <= published_code:
        raise SystemExit(f'Refusing to publish versionCode {manifest["versionCode"]}: '
                         f'{target} already has {published_code}')
    target.mkdir(parents=True, exist_ok=True, mode=0o700)
    shutil.copyfile(apk, target / 'relay.apk.next')
    os.replace(target / 'relay.apk.next', target / 'relay.apk')
    (target / 'release.json.next').write_text(json.dumps(manifest) + '\n')
    os.replace(target / 'release.json.next', target / 'release.json')
    print('Published Android package in', target)
