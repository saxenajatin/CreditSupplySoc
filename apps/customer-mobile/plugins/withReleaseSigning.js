// Config plugin: sign Android release builds with the society's upload key.
//
// The key never lives in the repository. Gradle reads it from project properties, set either in
// ~/.gradle/gradle.properties or as ORG_GRADLE_PROJECT_<NAME> environment variables:
//   CSSL_UPLOAD_STORE_FILE      absolute path of the .jks keystore
//   CSSL_UPLOAD_STORE_PASSWORD  keystore password
//   CSSL_UPLOAD_KEY_ALIAS       key alias
//   CSSL_UPLOAD_KEY_PASSWORD    key password
// A release build without them fails, so no release APK/AAB is ever signed with the public debug key.
const { withAppBuildGradle } = require('expo/config-plugins');

const MARK = '// @cssl-release-signing';

const SIGNING_CONFIG = `
        ${MARK}: release key from Gradle properties, never from the repository.
        release {
            if (project.hasProperty('CSSL_UPLOAD_STORE_FILE')) {
                storeFile file(project.property('CSSL_UPLOAD_STORE_FILE'))
                storePassword project.property('CSSL_UPLOAD_STORE_PASSWORD')
                keyAlias project.property('CSSL_UPLOAD_KEY_ALIAS')
                keyPassword project.property('CSSL_UPLOAD_KEY_PASSWORD')
            }
        }`;

const GUARD = `
${MARK}: a release build without the upload key fails instead of being signed with the debug key.
gradle.taskGraph.whenReady { graph ->
    def wantsRelease = graph.allTasks.any { it.project == project && it.name.toLowerCase().contains('release') }
    if (wantsRelease && !project.hasProperty('CSSL_UPLOAD_STORE_FILE')) {
        throw new GradleException('Release signing key missing: set CSSL_UPLOAD_STORE_FILE, CSSL_UPLOAD_STORE_PASSWORD, ' +
            'CSSL_UPLOAD_KEY_ALIAS and CSSL_UPLOAD_KEY_PASSWORD in ~/.gradle/gradle.properties (docs/modules/AGENT_MOBILE.md, CUSTOMER_MOBILE.md).')
    }
}
`;

function applySigning(gradle) {
  if (gradle.includes(MARK)) return gradle;
  const signingStart = gradle.search(/signingConfigs\s*\{/);
  if (signingStart < 0) throw new Error('withReleaseSigning: no signingConfigs block in android/app/build.gradle');
  const open = gradle.indexOf('{', signingStart) + 1;
  let out = gradle.slice(0, open) + SIGNING_CONFIG + gradle.slice(open);

  // In buildTypes { release { ... } } switch the debug key to the release key.
  const buildTypes = out.search(/buildTypes\s*\{/);
  const release = buildTypes < 0 ? -1 : out.slice(buildTypes).search(/\brelease\s*\{/);
  if (release < 0) throw new Error('withReleaseSigning: no buildTypes.release block in android/app/build.gradle');
  const releaseAt = buildTypes + release;
  const rest = out.slice(releaseAt);
  const switched = rest.replace(/signingConfig\s+signingConfigs\.debug/, 'signingConfig signingConfigs.release');
  if (switched === rest) throw new Error('withReleaseSigning: buildTypes.release does not use signingConfigs.debug as expected');
  out = out.slice(0, releaseAt) + switched;
  return out + GUARD;
}

module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (cfg) => {
    if (cfg.modResults.language !== 'groovy') throw new Error('withReleaseSigning: only a Groovy android/app/build.gradle is supported');
    cfg.modResults.contents = applySigning(cfg.modResults.contents);
    return cfg;
  });
};
module.exports.applySigning = applySigning;
