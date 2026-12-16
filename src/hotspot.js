'use strict';
/**
 * شبكة الحاسوب (Mobile hotspot) من برق.
 *
 * ويندوز ما بيديش برنامج عادي يتحكم في الهوت سبوت غير عن طريق WinRT:
 *   Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager
 * فالتنفيذ في سكربت PowerShell مضمّن هنا (PS_SCRIPT)، والملف ده بيديره: بيولّد اسم شبكة
 * وباسورد عشوائيين لكل جلسة، بينادي السكربت، وبيقرا ردّه (سطر JSON).
 *
 * ليه السكربت مضمّن مش ملف .ps1 جانب؟ لأن البرنامج بيتحزم في app.asar، وويندوز ما يقدرش
 * ينفّذ سكربت جوه أرشيف؛ فبنكتبه في مجلد مؤقت وقت التشغيل.
 *
 * ملاحظات حقيقية:
 *  - الخاصية موجودة من ويندوز 10. على ويندوز 7/8 مفيش WinRT تثبيت، فبترجع رسالة واضحة.
 *  - الاقتران بالـ QR شغّال من غير الهوت سبوت؛ الهوت سبوت بس بيخلي الجوال يدخل الشبكة لوحده.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const SSID_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const PASS_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

/** سكربت PowerShell: تشغيل/إيقاف/حالة شبكة الحاسوب، ويطبع سطر JSON واحد. */
const PS_SCRIPT = String.raw`# برق — تشغيل/إيقاف شبكة الحاسوب (Mobile hotspot) من ويندوز.
# يُكتب في مجلد مؤقت ويُنفَّذ من src/hotspot.js. يطبع سطر JSON واحد فقط.
# يعتمد على WinRT: NetworkOperatorTetheringManager — متاح من ويندوز 10.
param(
  [ValidateSet('start', 'stop', 'status')][string]$Action = 'status',
  [string]$Ssid = '',
  [string]$Passphrase = ''
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Send-Json($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 4))
}

try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name.StartsWith('IAsyncOperation')
    })[0]

  function Await($op, [Type]$resultType) {
    $m = $asTaskGeneric.MakeGenericMethod($resultType)
    $t = $m.Invoke($null, @($op))
    $t.Wait(-1) | Out-Null
    $t.Result
  }

  $null = [Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager, Windows.Networking.NetworkOperators, ContentType = WindowsRuntime]
  $null = [Windows.Networking.NetworkOperators.NetworkOperatorTetheringAccessPointConfiguration, Windows.Networking.NetworkOperators, ContentType = WindowsRuntime]
  $null = [Windows.Networking.NetworkOperators.NetworkOperatorTetheringOperationResult, Windows.Networking.NetworkOperators, ContentType = WindowsRuntime]
  $null = [Windows.Networking.Connectivity.NetworkInformation, Windows.Networking.Connectivity, ContentType = WindowsRuntime]

  $profile = [Windows.Networking.Connectivity.NetworkInformation]::GetInternetConnectionProfile()
  if ($null -eq $profile) {
    Send-Json @{ ok = $false; error = 'no_internet'; message = 'ويندوز مش لاقي اتصال إنترنت شغال. الهوت سبوت محتاج اتصال (واي فاي أو سلك) عشان يوزعه.' }
    exit 0
  }

  $tm = [Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager]::CreateFromConnectionProfile($profile)
  if ($null -eq $tm) {
    Send-Json @{ ok = $false; error = 'no_manager'; message = 'ويندوز مش مسموح بتشغيل الهوت سبوت على الاتصال الحالي.' }
    exit 0
  }

  $state = [string]$tm.TetheringOperationalState

  if ($Action -eq 'status') {
    $cur = $tm.GetCurrentAccessPointConfiguration()
    Send-Json @{ ok = $true; state = $state; ssid = [string]$cur.Ssid; passphrase = [string]$cur.Passphrase; clients = [int]$tm.ClientCount }
    exit 0
  }

  if ($Action -eq 'stop') {
    if ($state -ne 'On') {
      Send-Json @{ ok = $true; state = $state; message = 'الشبكة كانت مقفولة اصلا.' }
      exit 0
    }
    $r = Await ($tm.StopTetheringAsync()) ([Windows.Networking.NetworkOperators.NetworkOperatorTetheringOperationResult])
    Send-Json @{ ok = ([string]$r.Status -eq 'Success'); state = [string]$tm.TetheringOperationalState; status = [string]$r.Status; message = [string]$r.AdditionalErrorMessage }
    exit 0
  }

  if ($Ssid.Length -lt 1 -or $Ssid.Length -gt 32 -or $Passphrase.Length -lt 8 -or $Passphrase.Length -gt 63) {
    Send-Json @{ ok = $false; error = 'bad_args'; message = 'اسم الشبكة لازم 1-32 حرف، والباسورد 8-63 حرف.' }
    exit 0
  }

  $cfg = [Windows.Networking.NetworkOperators.NetworkOperatorTetheringAccessPointConfiguration]::new()
  $cfg.Ssid = $Ssid
  $cfg.Passphrase = $Passphrase
  $c = Await ($tm.ConfigureAccessPointAsync($cfg)) ([Windows.Networking.NetworkOperators.NetworkOperatorTetheringOperationResult])
  if ([string]$c.Status -ne 'Success') {
    Send-Json @{ ok = $false; error = 'configure_failed'; status = [string]$c.Status; message = [string]$c.AdditionalErrorMessage }
    exit 0
  }

  $r = Await ($tm.StartTetheringAsync()) ([Windows.Networking.NetworkOperators.NetworkOperatorTetheringOperationResult])
  # ويندوز بيرجع Success قبل ما الحالة تبقى On أحياناً؛ بنستنى شوية
  for ($i = 0; $i -lt 10 -and [string]$tm.TetheringOperationalState -ne 'On'; $i++) {
    Start-Sleep -Milliseconds 300
  }
  $cur = $tm.GetCurrentAccessPointConfiguration()
  Send-Json @{
    ok      = ([string]$r.Status -eq 'Success')
    status  = [string]$r.Status
    state   = [string]$tm.TetheringOperationalState
    ssid    = [string]$cur.Ssid
    clients = [int]$tm.ClientCount
    message = [string]$r.AdditionalErrorMessage
  }
  exit 0
}
catch {
  Send-Json @{ ok = $false; error = 'exception'; message = $_.Exception.Message }
  exit 0
}
`;

/** حروف عشوائية بلا حروف ملتبسة (0/O، 1/l/I) عشان تتنقل بسهولة لو المستخدم كتبها بإيده. */
function pick(chars, n) {
  const out = [];
  const bytes = crypto.randomBytes(n * 3);
  for (let i = 0; i < bytes.length && out.length < n; i++) {
    const limit = 256 - (256 % chars.length);
    if (bytes[i] < limit) out.push(chars[bytes[i] % chars.length]);
  }
  while (out.length < n) out.push(chars[crypto.randomInt(chars.length)]);
  return out.join('');
}

const randomSsid = () => 'Barq-' + pick(SSID_CHARS, 4);
const randomPass = () => pick(PASS_CHARS, 12);

/** آخر سطر JSON في مخرجات PowerShell (السكربت بيطبع سطر واحد، بس ويندوز ساعات بيضيف تحذيرات). */
function lastJson(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].startsWith('{')) {
      try { return JSON.parse(lines[i]); } catch (_) { /* جرّب اللي قبله */ }
    }
  }
  return null;
}

class Hotspot {
  constructor({ platform = process.platform, scriptPath, execPath } = {}) {
    this.platform = platform;
    this.scriptPath = scriptPath || '';
    this.execPath = execPath || 'powershell.exe';
    // joinedAt: جهاز برق ظهر على الشبكة. pairedAt: جلسة برق حقيقية (بروتوكول برق) من نفس الجهاز.
    this.state = { active: false, ssid: '', pass: '', startedAt: 0, joinedAt: 0, joinedPeerId: '', joinedPeerName: '', pairedAt: 0, pairedPeerId: '', error: '' };
  }

  get supported() { return this.platform === 'win32'; }

  /** يكتب سكربت PowerShell في مجلد مؤقت (مرة واحدة) ويرجع مساره. */
  _script() {
    if (this.scriptPath) return this.scriptPath;
    const dir = path.join(os.tmpdir(), 'barq-hotspot');
    const file = path.join(dir, 'hotspot.ps1');
    try {
      let current = '';
      try { current = fs.readFileSync(file, 'utf8'); } catch (_) { /* مفيش */ }
      if (current.indexOf('NetworkOperatorTetheringManager') < 0) {
        fs.mkdirSync(dir, { recursive: true });
        // BOM عشان PowerShell 5.1 يقرا العربي صح
        fs.writeFileSync(file, '\uFEFF' + PS_SCRIPT, 'utf8');
      }
      this.scriptPath = file;
    } catch (_) { /* هنجرّب التنفيذ بالمسار اللي معانا */ }
    return file;
  }

  _run(action, extra = []) {
    return new Promise((resolve) => {
      if (!this.supported) {
        resolve({ ok: false, error: 'unsupported', message: 'شبكة الحاسوب متاحة من ويندوز 10 وأحدث فقط.' });
        return;
      }
      const args = [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
        '-File', this._script(), '-Action', action, ...extra
      ];
      execFile(this.execPath, args, { windowsHide: true, timeout: 45000, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
        const parsed = lastJson(stdout);
        if (parsed) { resolve(parsed); return; }
        const msg = err ? (err.killed ? 'السكربت أخد وقت أطول من المسموح.' : err.message) : String(stderr || '').trim();
        resolve({ ok: false, error: 'no_output', message: msg || 'مفيش رد من ويندوز.' });
      });
    });
  }

  /** حالة الشبكة كما يراها ويندوز الآن. */
  async status() {
    const r = await this._run('status');
    if (r.ok) {
      this.state.active = String(r.state) === 'On';
      if (r.ssid) this.state.ssid = String(r.ssid);
      if (this.state.active && r.passphrase) this.state.pass = String(r.passphrase);
      if (!this.state.active) this.state.pass = '';
      this.state.error = '';
    } else {
      this.state.error = r.message || '';
    }
    return r;
  }

  /** تشغيل شبكة جديدة بباسورد عشوائي (كل جلسة باسوردها). */
  async start() {
    if (!this.supported) return { ok: false, error: 'unsupported', message: 'شبكة الحاسوب متاحة من ويندوز 10 وأحدث فقط.' };
    const ssid = randomSsid();
    const pass = randomPass();
    const r = await this._run('start', ['-Ssid', ssid, '-Passphrase', pass]);
    if (r.ok) {
      this.state = { active: true, ssid: r.ssid || ssid, pass, startedAt: Date.now(), joinedAt: 0, joinedPeerId: '', joinedPeerName: '', pairedAt: 0, pairedPeerId: '', error: '' };
    } else {
      this.state = { active: false, ssid: '', pass: '', startedAt: 0, joinedAt: 0, joinedPeerId: '', joinedPeerName: '', pairedAt: 0, pairedPeerId: '', error: r.message || 'تعذّر تشغيل شبكة الحاسوب.' };
    }
    return r;
  }

  async stop() {
    const r = await this._run('stop');
    this.state = { active: false, ssid: '', pass: '', startedAt: 0, joinedAt: 0, joinedPeerId: '', joinedPeerName: '', pairedAt: 0, pairedPeerId: '', error: r.ok ? '' : (r.message || '') };
    return r;
  }

  /** جلسة جديدة: وقف ثم تشغيل بباسورد جديد. */
  async restart() {
    if (this.state.active) await this.stop();
    return this.start();
  }

  /** جهاز برق ظهر على الشبكة — ده «دخل الشبكة» بس، مش اقتران. */
  markJoined(peerId) {
    if (!this.state.active || this.state.joinedAt) return false;
    this.state.joinedAt = Date.now();
    this.state.joinedPeerId = String(peerId || '');
    return true;
  }

  /**
   * اقتران مؤكَّد: لازم جلسة برق حقيقية (بروتوكول برق على TCP) من نفس الجهاز اللي ظهر على الشبكة.
   * ظهور الجهاز لوحده مايتحسبش اقتران.
   */
  markPaired(peerId) {
    if (!this.state.active || this.state.pairedAt) return false;
    const id = String(peerId || '');
    // جهاز تاني غير اللي ظهر على الشبكة مايتحسبش اقتران للجهاز ده
    if (this.state.joinedPeerId && id && id !== this.state.joinedPeerId) return false;
    // جلسة برق نفسها دليل كافي: لو مفيش «دخل الشبكة» مسجّل (الاكتشاف ممكن يتأخر) بنسجّله دلوقتي
    if (!this.state.joinedAt) { this.state.joinedAt = Date.now(); this.state.joinedPeerId = id; }
    this.state.pairedAt = Date.now();
    this.state.pairedPeerId = id;
    return true;
  }

  get joined() { return !!this.state.joinedAt; }
  get paired() { return !!this.state.pairedAt; }
}

module.exports = { Hotspot, randomSsid, randomPass, lastJson, PS_SCRIPT };
