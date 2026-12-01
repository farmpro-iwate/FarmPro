import { FormEvent, useEffect, useState } from 'react';
import { Alert, Button, Card, CardContent, Divider, Stack, TextField, Typography } from '@mui/material';
import { Link as RouterLink, useLocation, useNavigate } from 'react-router-dom';
import { finishLineLogin, login, startPasswordReset, verifyPasswordReset } from '../services/authClient';
import { isIosCapacitorRuntime } from '../utils/isIosCapacitorRuntime';

export function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const isBundledIos = isIosCapacitorRuntime(window.location.protocol);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [iosNetworkCheck, setIosNetworkCheck] = useState('');
  const [iosNetworkChecking, setIosNetworkChecking] = useState(false);
  const [lineAvailable, setLineAvailable] = useState(false);
  useEffect(() => {
    if (isBundledIos) return;
    let active = true;
    void fetch('/api/auth/line/availability', { credentials: 'same-origin' })
      .then(async response => response.ok ? response.json() as Promise<{ available?: boolean }> : null)
      .then(result => { if (active) setLineAvailable(result?.available === true); })
      .catch(() => {});
    return () => { active = false; };
  }, [isBundledIos]);
  useEffect(() => {
    if (isBundledIos || !lineAvailable || new URLSearchParams(location.search).get('line') !== 'complete') return;
    let active = true;
    void finishLineLogin().then(() => { if (active) navigate('/', { replace: true }); })
      .catch(err => { if (active) setError(err instanceof Error ? err.message : 'LINEログインに失敗しました。'); });
    return () => { active = false; };
  }, [isBundledIos, lineAvailable, location.search, navigate]);

  const [resetOpen, setResetOpen] = useState(false);
  const [resetEmail, setResetEmail] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [resetPassword, setResetPassword] = useState('');
  const [resetPasswordConfirm, setResetPasswordConfirm] = useState('');
  const [resetPending, setResetPending] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetMessage, setResetMessage] = useState('');
  const [resetError, setResetError] = useState('');

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setRunning(true);
    setError('');

    try {
      await login(email, password);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ログインに失敗しました。');
    } finally {
      setRunning(false);
    }
  };

  const handleStartReset = async () => {
    setResetMessage('');
    setResetError('');
    if (!resetEmail.trim()) {
      setResetError('登録したメールアドレスを入力してください。');
      return;
    }

    setResetBusy(true);
    try {
      await startPasswordReset(resetEmail);
      setResetPending(true);
      setResetCode('');
      setResetMessage('登録メールアドレス宛てに確認コードを送信しました。');
    } catch (err) {
      setResetError(err instanceof Error ? err.message : '確認コードを送信できませんでした。');
    } finally {
      setResetBusy(false);
    }
  };

  const handleVerifyReset = async () => {
    setResetMessage('');
    setResetError('');
    if (!/^\d{6}$/.test(resetCode.trim())) {
      setResetError('6桁の確認コードを入力してください。');
      return;
    }
    if (resetPassword.length < 8) {
      setResetError('新しいパスワードは8文字以上で入力してください。');
      return;
    }
    if (resetPassword !== resetPasswordConfirm) {
      setResetError('新しいパスワードの確認入力が一致しません。');
      return;
    }

    setResetBusy(true);
    try {
      await verifyPasswordReset(resetEmail, resetCode, resetPassword);
      setEmail(resetEmail.trim());
      setPassword('');
      setResetCode('');
      setResetPassword('');
      setResetPasswordConfirm('');
      setResetPending(false);
      setResetOpen(false);
      setResetMessage('');
      setError('パスワードを再設定しました。新しいパスワードでログインしてください。');
    } catch (err) {
      setResetError(err instanceof Error ? err.message : 'パスワードを再設定できませんでした。');
    } finally {
      setResetBusy(false);
    }
  };


  // Safe, read-only diagnostic for the bundled iOS app. It sends no account data
  // and is shown only if login already failed.
  const runIosNetworkCheck = async () => {
    setIosNetworkChecking(true);
    const checks: string[] = [`WebView: ${window.location.protocol}`];
    for (const [label, endpoint] of [
      ['アプリ内API経路', '/api/health'],
      ['HTTPS直接接続', 'https://app.farmpro-app.jp/api/health'],
    ] as const) {
      try {
        const response = await fetch(endpoint, { cache: 'no-store' });
        checks.push(`${label}: HTTP ${response.status}`);
      } catch (caught) {
        const name = caught instanceof Error ? caught.name : 'Error';
        const message = caught instanceof Error ? caught.message : String(caught);
        checks.push(`${label}: ${name}: ${message.slice(0, 160)}`);
      }
    }
    // A direct native HTTP call separates WKWebView/fetch issues from native network issues.
    // This GET requests only the public health endpoint, never credentials or farm records.
    // Capacitor is provided by the native WebView. The browser-only web build
    // must not depend on @capacitor/core, which is not part of client/package.json.
    const nativeWindow = window as Window & {
      Capacitor?: {
        getPlatform?: () => string;
        Plugins?: {
          CapacitorHttp?: {
            get: (request: { url: string; connectTimeout: number; readTimeout: number }) => Promise<{ status: number }>;
          };
        };
      };
    };
    const nativeHttp = nativeWindow.Capacitor?.Plugins?.CapacitorHttp;
    checks.push(`ネイティブ環境: ${nativeWindow.Capacitor?.getPlatform?.() ?? '未検出'}`);
    if (!nativeHttp) {
      checks.push('ネイティブHTTPS: プラグイン未検出');
    } else {
      try {
        const response = await nativeHttp.get({
          url: 'https://app.farmpro-app.jp/api/health',
          connectTimeout: 8000,
          readTimeout: 8000,
        });
        checks.push(`ネイティブHTTPS: HTTP ${response.status}`);
      } catch (caught) {
        const name = caught instanceof Error ? caught.name : 'Error';
        const message = caught instanceof Error ? caught.message : String(caught);
        checks.push(`ネイティブHTTPS: ${name}: ${message.slice(0, 160)}`);
      }
    }
    setIosNetworkCheck(checks.join(' / '));
    setIosNetworkChecking(false);
  };

  return (
    <Stack minHeight="100vh" alignItems="center" justifyContent="center" px={2} py={4}>
      <Card sx={{ width: '100%', maxWidth: 420 }}>
        <CardContent>
          {!isBundledIos && lineAvailable && <Stack spacing={1.5} sx={{ mb: 2 }}><Typography fontWeight={800}>LINEでログイン</Typography><Button component="a" href="/api/auth/line/start" variant="contained" fullWidth>LINEでログイン</Button></Stack>}
          <Stack spacing={2}>
            <Stack component="form" spacing={2} onSubmit={handleSubmit}>
              <Stack spacing={0.5}>
                <Typography variant="h5" fontWeight={900}>FarmPro ログイン</Typography>
                <Typography color="text.secondary">
                  FarmProを利用するためのログインです。
                </Typography>
              </Stack>

              <TextField
                label="メールアドレス"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                autoComplete="email"
                required
                fullWidth
              />
              <TextField
                label="パスワード"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
                required
                fullWidth
              />

              {error && <Alert severity={error.startsWith('パスワードを再設定') ? 'success' : 'error'}>{error}</Alert>}
              {error && isIosCapacitorRuntime(window.location.protocol) && (
                <Stack spacing={1}>
                  <Button type="button" size="small" variant="outlined" disabled={iosNetworkChecking} onClick={() => void runIosNetworkCheck()}>
                    {iosNetworkChecking ? '通信を確認しています…' : '通信診断（個人情報は送信しません）'}
                  </Button>
                  {iosNetworkCheck && <Alert severity="info" sx={{ overflowWrap: 'anywhere' }}>{iosNetworkCheck}</Alert>}
                </Stack>
              )}

              <Button type="submit" variant="contained" size="large" disabled={running}>
                {running ? 'ログイン中…' : 'ログイン'}
              </Button>

              <Button
                type="button"
                variant="text"
                onClick={() => {
                  setResetOpen((prev) => !prev);
                  setResetEmail((prev) => prev || email);
                  setResetError('');
                  setResetMessage('');
                }}
              >
                パスワードを忘れた方
              </Button>
            </Stack>

            {resetOpen && (
              <Card variant="outlined">
                <CardContent>
                  <Stack spacing={1.5}>
                    <Typography fontWeight={800}>パスワードを再設定</Typography>
                    <Typography variant="body2" color="text.secondary">
                      登録したメールアドレスへ6桁の確認コードを送ります。
                    </Typography>
                    <TextField
                      label="登録メールアドレス"
                      type="email"
                      value={resetEmail}
                      onChange={(event) => setResetEmail(event.target.value)}
                      disabled={resetPending || resetBusy}
                      autoComplete="email"
                      fullWidth
                    />

                    {!resetPending ? (
                      <Button type="button" variant="outlined" onClick={handleStartReset} disabled={resetBusy}>
                        {resetBusy ? '送信中…' : '確認コードを送信'}
                      </Button>
                    ) : (
                      <>
                        <Alert severity="warning">
                          確認メールが見つからない場合は、迷惑メールフォルダも確認してください。
                        </Alert>
                        <TextField
                          label="6桁の確認コード"
                          value={resetCode}
                          onChange={(event) => setResetCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                          inputProps={{ inputMode: 'numeric', maxLength: 6 }}
                          autoComplete="one-time-code"
                          fullWidth
                        />
                        <TextField
                          label="新しいパスワード（8文字以上）"
                          type="password"
                          value={resetPassword}
                          onChange={(event) => setResetPassword(event.target.value)}
                          autoComplete="new-password"
                          fullWidth
                        />
                        <TextField
                          label="新しいパスワード（確認）"
                          type="password"
                          value={resetPasswordConfirm}
                          onChange={(event) => setResetPasswordConfirm(event.target.value)}
                          autoComplete="new-password"
                          fullWidth
                        />
                        <Button type="button" variant="contained" onClick={handleVerifyReset} disabled={resetBusy}>
                          {resetBusy ? '変更中…' : '確認してパスワードを変更'}
                        </Button>
                        <Button type="button" variant="text" onClick={handleStartReset} disabled={resetBusy}>
                          確認コードを再送信
                        </Button>
                      </>
                    )}

                    {resetMessage && <Alert severity="info">{resetMessage}</Alert>}
                    {resetError && <Alert severity="error">{resetError}</Alert>}
                  </Stack>
                </CardContent>
              </Card>
            )}

            {!isBundledIos && (
              <>
                <Divider>初めての方</Divider>
                <Button component={RouterLink} to="/register" variant="outlined" size="large" fullWidth>
                  無料で利用登録する
                </Button>
                <Typography variant="body2" color="text.secondary" textAlign="center">
                  Freeプランとして登録されます。
                </Typography>
              </>
            )}
          </Stack>
        </CardContent>
      </Card>
    </Stack>
  );
}
