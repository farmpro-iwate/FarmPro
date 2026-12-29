# LINE 本人再認証・請求先メール確認（第1段階、未公開）

基準: release/updates-only-from-live-20261215 @ f82c3a9cd9d000373c203b4c42c685bc51d82b5e (#1229 統合後)。現行のLINE有料申込停止ガードを維持する。

## この変更

- 通常のLINEログインと異なる専用台帳。OAuth state/nonce、PKCE S256、prompt=login、max_age=0、LINE verifyが返す認証時刻を確認し、既存のLINE専用owner/farm/subjectと一致した時だけ5分の証明を発行。
- 証明・メールコードの利用を **同じ厳密なBearer値のハッシュと同じブラウザー秘密値** に束縛。OAuth交換開始は1回、メールコード発行は証明1回限り。
- 6桁コードは10分、5失敗で破棄。同一利用者・同一宛先は60秒間隔、1時間5回まで。コードはサーバー秘密鍵を用いるHMACでのみ保存。
- コード消費と独立請求先メール連絡先の確定は単一台帳の原子的置換・既存lifecycleLock下で実行。既存users.json（ログインメール・LINE subject・農場・プラン）を変更しない。
- 現行のメール登録、他の請求先確定、退会、利用停止を都度再確認。台帳破損時は初期化せず停止。
- 発行関数のコード・ブラウザー秘密値はサーバー内でのみ使用する。HTTPレスポンス本文やURL・ログに出してはならない。

## 絶対にまだ解放しない項目

この段階にはHTTPルート、UI、実メール送信、課金連携がない。通常ログインと本番決済に変更はない。
以下を完了するまで新台帳を本番の有料申込・認証資格として使用しない。

1. 専用のHTTPSコールバックとLINE Developers側の設定、Secure/HttpOnly/SameSite cookie、origin/CSRF・no-store、認証済みPOSTによる開始と確認、専用メール送信・失敗通知を隔離環境で実装する。既存通常ログインcallback/handoffに転用しない。
2. 現行Bearerは現在の値を束縛できるが、ログアウト時のサーバー失効や発行ごとの一意なセッションIDは未実装。セッションの交換・ログアウト/退会、別タブの失効時に証明を破棄できるようにする。
3. 12/26追記: 旧メール登録/変更のusers.json確定時も同一lifecycleLock内で確定済みの請求先メールとの衝突を拒否する。未確認メールは予約占有しない。先に本人確認済みの確定を行った側のみ成功する。ログイン/パスワード再設定のメール検索は変更しない。既存の登録・プラン変更・プロフィール変更との並行受入試験、HTTP検証、退会時の連絡先保有・削除方針、および既存users.json全体の古いスナップショットに対する更新競合対策は引き続き必要。
4. メール送信失敗/再送のUI・配信ジョブ・クラッシュ復旧。既存の原子的renameとプロセス内lockは単一writer想定であり、多台数運用や電源断の永続性まで保証しない。
5. LINEの認証済み請求先を利用したサーバー生成checkoutと銀行申込の拘束、テスト環境Standard/Pro契約、既存データ保持、二重請求防止、退会/再ログイン/農場分離。実課金せず隔離全回帰試験に合格してから公開判定する。

参考: LINE Developers の Web app integration / PKCE / Verify ID token:
https://developers.line.biz/en/docs/line-login/integrate-line-login/
https://developers.line.biz/en/reference/line-login/#verify-id-token


## 12/29 — セッション失効の基盤
新規Bearerに発行ごとのランダムsessionIdを付与し、従来Bearerは通常認証で引き続き有効だが請求先確認には再ログインが必要。請求先専用台帳に失効済みBearerのハッシュと期限を保存し、同一lifecycleLockで未完了の証明を破棄する。OAuth交換中の取り消しも安全側停止。通常のログイン・課金は変更しない。HTTPログアウトへの接続、通常ログインの全面的なサーバー失効、メール送信/UI/決済は残工程。


## 12/29 — HTTP受付アダプター
専用HTTPS callback、Secure/HttpOnly/SameSite=Lax cookie、同一OriginとBearerのPOST必須、no-store/no-referrer、入力スキーマと汎用エラー、専用注入メール送信、メール失敗時の請求先セッション失効、logout APIを実装。架空provider・mail adapterのHTTP 5試験合格。app.tsにはまだmountしない。実画面・クライアントログアウト連携、通常ログインの失効、実LINE専用callback設定、専用メール配信と決済は未接続。本番の既存停止ガードを維持する。


## 12/29 — クライアント画面と通信部品
LINE専用の本人確認・請求先メール画面（未ルーティング）と同一origin/BearerのAPI、callback先制限、セッション切替中の応答拒否、確認メール失敗表示、ログアウト用失効要求部品を追加。新規7試験合格。実際のアプリルートとlogoutへの接続、専用provider/mailの設定、決済拘束、隔離環境の一連実機試験が残る。本番公開しない。
