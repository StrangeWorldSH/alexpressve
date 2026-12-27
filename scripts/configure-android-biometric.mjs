import fs from 'node:fs';
import path from 'node:path';

const androidRoot = path.resolve('android');
const javaRoot = path.join(androidRoot, 'app', 'src', 'main', 'java');
const gradleFile = [path.join(androidRoot, 'app', 'build.gradle'), path.join(androidRoot, 'app', 'build.gradle.kts')].find((p) => fs.existsSync(p));
if (!fs.existsSync(javaRoot) || !gradleFile) throw new Error('No se encontró el proyecto Android de Capacitor. Ejecuta cap sync android antes.');

function findMainActivity(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { const nested = findMainActivity(full); if (nested) return nested; }
    else if (entry.name === 'MainActivity.java' || entry.name === 'MainActivity.kt') return full;
  }
  return null;
}
const mainActivityPath = findMainActivity(javaRoot);
if (!mainActivityPath) throw new Error('No se encontró MainActivity.java/kt.');
const activitySource = fs.readFileSync(mainActivityPath, 'utf8');
const packageMatch = activitySource.match(/^package\s+([\w.]+)\s*;?/m);
if (!packageMatch) throw new Error('No se pudo detectar el package de MainActivity.');
const packageName = packageMatch[1];
const pluginPath = path.join(path.dirname(mainActivityPath), 'AlExpressBiometricPlugin.java');

const pluginSource = [
  'package __PACKAGE__;',
  '',
  'import androidx.biometric.BiometricManager;',
  'import androidx.biometric.BiometricPrompt;',
  'import androidx.core.content.ContextCompat;',
  'import androidx.fragment.app.FragmentActivity;',
  'import com.getcapacitor.JSObject;',
  'import com.getcapacitor.Plugin;',
  'import com.getcapacitor.PluginCall;',
  'import com.getcapacitor.PluginMethod;',
  'import com.getcapacitor.annotation.CapacitorPlugin;',
  '',
  '@CapacitorPlugin(name = "AlExpressBiometric")',
  'public class AlExpressBiometricPlugin extends Plugin {',
  '  @PluginMethod',
  '  public void isAvailable(PluginCall call) {',
  '    int result = BiometricManager.from(getContext()).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG);',
  '    JSObject response = new JSObject();',
  '    response.put("available", result == BiometricManager.BIOMETRIC_SUCCESS);',
  '    call.resolve(response);',
  '  }',
  '',
  '  @PluginMethod',
  '  public void authenticate(PluginCall call) {',
  '    if (!(getActivity() instanceof FragmentActivity)) {',
  '      JSObject response = new JSObject();',
  '      response.put("success", false);',
  '      response.put("reason", "fragment_activity_unavailable");',
  '      call.resolve(response);',
  '      return;',
  '    }',
  '    String subtitle = call.getString("reason", "Confirma tu identidad para abrir AlExpressVE.");',
  '    BiometricPrompt.PromptInfo promptInfo = new BiometricPrompt.PromptInfo.Builder()',
  '      .setTitle("Desbloquear AlExpressVE")',
  '      .setSubtitle(subtitle)',
  '      .setNegativeButtonText("Cancelar")',
  '      .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)',
  '      .build();',
  '    BiometricPrompt prompt = new BiometricPrompt((FragmentActivity) getActivity(), ContextCompat.getMainExecutor(getContext()), new BiometricPrompt.AuthenticationCallback() {',
  '      @Override',
  '      public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {',
  '        JSObject response = new JSObject();',
  '        response.put("success", true);',
  '        call.resolve(response);',
  '      }',
  '      @Override',
  '      public void onAuthenticationError(int errorCode, CharSequence errString) {',
  '        JSObject response = new JSObject();',
  '        response.put("success", false);',
  '        response.put("reason", String.valueOf(errorCode));',
  '        call.resolve(response);',
  '      }',
  '    });',
  '    prompt.authenticate(promptInfo);',
  '  }',
  '}'
].join('\n').replace('__PACKAGE__', packageName) + '\n';
fs.writeFileSync(pluginPath, pluginSource, 'utf8');

let gradle = fs.readFileSync(gradleFile, 'utf8');
const dependency = gradleFile.endsWith('.kts') ? 'implementation("androidx.biometric:biometric:1.1.0")' : "implementation 'androidx.biometric:biometric:1.1.0'";
if (!gradle.includes('androidx.biometric:biometric')) {
  if (!/dependencies\s*\{/.test(gradle)) throw new Error('No se encontró el bloque dependencies del Gradle Android.');
  gradle = gradle.replace(/dependencies\s*\{/, (match) => match + '\n    ' + dependency);
  fs.writeFileSync(gradleFile, gradle, 'utf8');
}

let activity = fs.readFileSync(mainActivityPath, 'utf8');
if (!activity.includes('AlExpressBiometricPlugin')) {
  if (mainActivityPath.endsWith('.java')) {
    if (/super\.onCreate\s*\(/.test(activity)) activity = activity.replace(/(super\.onCreate\s*\([^)]*\)\s*;)/, 'registerPlugin(AlExpressBiometricPlugin.class);\n        $1');
    else activity = activity.replace(/(public\s+class\s+MainActivity\s+extends\s+BridgeActivity\s*\{)/, '$1\n    @Override\n    public void onCreate(android.os.Bundle savedInstanceState) {\n        registerPlugin(AlExpressBiometricPlugin.class);\n        super.onCreate(savedInstanceState);\n    }');
  } else {
    if (/super\.onCreate\s*\(/.test(activity)) activity = activity.replace(/(super\.onCreate\s*\([^)]*\))/, 'registerPlugin(AlExpressBiometricPlugin::class.java)\n        $1');
    else activity = activity.replace(/(class\s+MainActivity\s*:\s*BridgeActivity\s*\(\s*\)\s*\{?)/, '$1\n    override fun onCreate(savedInstanceState: android.os.Bundle?) {\n        registerPlugin(AlExpressBiometricPlugin::class.java)\n        super.onCreate(savedInstanceState)\n    }');
  }
  if (!activity.includes('AlExpressBiometricPlugin')) throw new Error('No se pudo registrar AlExpressBiometricPlugin en MainActivity.');
  fs.writeFileSync(mainActivityPath, activity, 'utf8');
}
console.log('Plugin AlExpressBiometric registrado con BIOMETRIC_STRONG.');
