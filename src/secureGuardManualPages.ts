import type { Express, Request, Response, NextFunction } from 'express';
import { requireMspAdmin, requireSecureGuardIdentity } from './middleware/secureGuardAuth';
import type { SecureGuardIdentityService } from './services/secureGuardIdentityService';
import type { SecureGuardRepo } from './services/secureGuardRepo';
import { manualScreenshots } from './secureGuardManualScreenshots';

// Fixed guides and real-browser screenshots of synthetic data only.
// Keep both outside public/ so static hosting cannot bypass authorization.
type CaptureName = keyof typeof manualScreenshots;
type Section = { id: string; title: string; description: string; body: string };
const figure = (name: CaptureName, alt: string, caption: string) =>
  `<figure class="sg-guide-figure"><div class="sg-guide-image" tabindex="0" role="region" aria-label="画面例（横にスクロールできます）"><img src="data:image/png;base64,${manualScreenshots[name]}" alt="${alt}" loading="lazy" decoding="async"></div><figcaption>${caption}</figcaption></figure>`;
const steps = (...items: string[]) => `<ol class="sg-guide-steps">${items.map(item => `<li>${item}</li>`).join('')}</ol>`;
const result = (text: string) => `<p class="sg-guide-result"><strong>ここまでできればOK：</strong>${text}</p>`;
const note = (text: string) => `<p class="sg-manual-note">${text}</p>`;
const link = (url: string, text: string) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${text}</a>`;
const login: Section = {
  id: 'login', title: 'ログインする・認証コードを入力する', description: 'メールアドレス・パスワード・本人確認',
  body: `<h3>1. ログインする</h3>${steps('登録したメールアドレスとパスワードを入力します。','「ログイン」を押します。')}
  ${figure('login','ログイン画面のメールアドレス、パスワード、ログインボタン','枠で囲んだ入力欄と「ログイン」を使用します。')}
  <h3>2. ご本人であることを確認する</h3>
  <p>パスワードとは別に、6桁の認証コードを使います。これを多要素認証（MFA）と呼びます。</p>
  ${steps('登録した認証方法に合わせ、認証アプリを開くか、届いたメールを確認します。','6桁の認証コードを入力して「認証してログイン」を押します。')}
  ${figure('mfa','メール認証画面の6桁の認証コード入力欄と認証ボタン','コードはメールまたは認証アプリで受け取ります。')}
  ${result('ログイン後のホーム画面が表示されます。')}
  <h3>初回だけ：認証方法を登録する</h3>
  ${figure('mfa_method','認証アプリとメール認証コードの選択画面','表示された認証方法を選びます。')}
  ${steps('「認証アプリ（推奨）」または「メール認証コード」を選びます。','認証アプリを選んだ場合は画面のQRコードを読み取り、アプリの6桁のコードを入力します。QRコードを読み取れない場合は画面の登録キーを使います。メール認証の場合はメールの6桁のコードを入力します。','バックアップコード10個が表示されたら、安全な場所へすべて保存し、「保存しました・利用を開始する」を押します。')}
  ${note('バックアップコードは1個につき1回だけ使えます。画面を閉じると再表示できません。パスワード、認証コード、登録キー、バックアップコードは誰にも伝えないでください。利用後は「ログアウト」を押します。')}`,
};
const adminSections: Section[] = [
  {
    id:'roles', title:'どちらの管理画面を使う？', description:'Secure GuardとDNSFilterの使い分け',
    body:`<div class="sg-guide-compare"><div><h3>Secure Guard（全体管理）</h3><ul><li>顧客を取り込む・確認する</li><li>顧客の初期管理者を招待する</li><li>割当数・使用数・超過対応を管理する</li><li>利用停止・監査履歴を確認する</li></ul></div><div><h3>DNSFilter（保護サービスの管理）</h3><ul><li>顧客を登録する・プランや割当数を設定する</li><li>拠点・保護設定・インストーラーを準備する</li><li>サイトの許可・遮断、端末の設定を行う</li><li>DNS通信ログ・仕入請求を確認する</li></ul>${link('https://app.dnsfilter.com/login','DNSFilter管理画面を開く')}</div></div>
    <p>DNSFilterで「Organization」と表示されるのは顧客企業、「Site」は拠点などの端末グループ、「Agent」は端末の保護用ソフトです。</p>`,
  },
  {
    id:'onboarding', title:'新しい顧客を登録する', description:'DNSFilter登録 → Secure Guard取り込み → 招待',
    body:`<h3>準備するもの</h3><ul><li>会社名、契約プラン、導入予定台数、利用開始予定日</li><li>初期管理者の氏名・メールアドレス</li><li>対象端末の種類、拠点、標準設定と例外</li></ul>
    <h3>1. DNSFilterで顧客を準備する</h3>
    ${figure('admin_list','全体管理の顧客一覧、新規顧客登録（DNSFilter）、再同期ボタン','最初に「新規顧客登録（DNSFilter）」を押します。')}
    ${steps('全体管理の「新規顧客登録（DNSFilter）」を押し、DNSFilterへログインします。','MSPのOrganization管理で顧客を追加し、会社名と所属を確認します。該当する契約方式ではSubscriptionsからPlan Type（プラン）とLicense Count（割当数）を保存します。','顧客のSiteを作り、承認済みの標準保護設定・ブロック画面を適用します。その顧客・Site専用の導入情報を準備します。')}
    <p>DNSFilterの操作は権限を持つ担当者が行います。画面構成が異なる場合：${link('https://help.dnsfilter.com/hc/en-us/articles/1500008111521-MSP-Organization-management','公式顧客管理ガイド')} ／ ${link('https://help.dnsfilter.com/hc/en-us/articles/43809316077715-Sales-managed-MSP-subscription-management','公式プラン・割当管理ガイド（該当契約の場合）')}</p>
    <h3>2. Secure Guardで取り込む</h3>
    ${steps('全体管理に戻り、画面を再読み込みします。顧客は自動で取り込まれます。必要に応じて「再同期」を押します。','同期結果が「失敗0件」で、対象が通常の顧客一覧に「連携済み・有効」と表示されることを確認します。','顧客名を押し、顧客詳細の名前とSiteを確認します。DNSFilterの割当数（参照用）を転記します。')}
    ${result('対象顧客が通常一覧に表示され、正しいSiteを確認できたら、次の「初期管理者を招待する」へ進みます。')}
    ${note('要確認や失敗の場合は、勝手に再作成・削除せず、同期結果と監査履歴を確認してください。導入情報は別顧客に使い回さないでください。')}`,
  },
  {
    id:'invitation', title:'初期管理者を招待する', description:'顧客の担当者に招待メールを送る',
    body:`${steps('顧客一覧から対象顧客を選び、「顧客詳細」に正しい会社名が表示されていることを確認します。','「管理者招待・利用者」に初期管理者のメールアドレスを入力します。','「初期管理者を招待」を押します。')}
    ${figure('admin_invite','管理者招待・利用者のメール入力欄と初期管理者を招待ボタン','招待先の会社名とメールアドレスを確認してから送信します。')}
    ${result('利用者一覧に登録待ち（pending）が表示され、本人が登録を完了すると有効（active）になります。revokedは利用停止済みです。')}
    <p>顧客に招待メールからの登録、本人確認、ログインを案内します。追加管理者は顧客管理画面から招待してもらいます。</p>
    ${note('招待受付はメールの到達や本人登録完了ではありません。結果が不明なら繰り返し送信せず、利用者一覧・監査履歴・配送状況を確認します。')}`,
  },
  {
    id:'licenses', title:'利用台数・ライセンス超過を確認する', description:'割当の記録・実利用数の確認・超過対応',
    body:`<h3>顧客ごとの利用状況</h3>
    ${steps('顧客一覧または「対象顧客」で顧客を選択します。','DNSFilterで設定している割当数と参照用の数字を確認し、必要なら入力して「割当数を転記」を押します。','「使用数・超過を確認」を押します。')}
    ${figure('admin_detail','顧客詳細、参照用割当数の入力欄、割当数を転記、使用数・超過を確認ボタン','赤枠の操作で使用数と判定を確認します。')}
    <dl class="sg-guide-dl"><dt>OK</dt><dd>取得した使用数が割当数以下。</dd><dt>OVERAGE（超過）</dt><dd>割当より使用数が多い状態。</dd><dt>UNKNOWN（不明）</dt><dd>確認できない状態。0台や超過なしとは扱いません。</dd></dl>
    <h3>超過が表示されたら</h3>
    ${figure('admin_overage','ライセンス超過への対応、対応方針、メモ入力、対応内容を記録ボタン','例：割当20台・利用23台・超過3台。')}
    ${steps('「不要な端末を整理する」か「割当ライセンス数を増やす」を選びます。','必要な対応をメモに入力し、「対応内容を記録」を押します。','実際に割当を変える必要がある場合は、顧客と確認後DNSFilterで変更し、参照用割当数も更新します。')}
    ${result('対応方針が記録されます。「対応状況を更新」は記録を読み直す操作です。')}
    ${note('参照用割当数の転記・対応記録は保護設定、契約、請求を変更しません。定期監視・Slack通知は稼働確認済みの場合のみ使用します。請求台数は別途正式な課金対象数を確認します。')}`,
  },
  {
    id:'operation', title:'端末を追加・撤去する／サイトを許可する', description:'保護設定の作業はDNSFilter側で実施',
    body:`<h3>端末の追加・入替</h3>${steps('会社名、端末の種類・台数、希望日を確認します。','対象顧客のSite用の導入情報をDNSFilterから取得し、承認済みの手順で案内します。旧端末を入れ替える場合は撤去手順も確認します。','顧客のご利用状況で登録と保護を確認し、実使用数・割当への影響を確認します。')}
    <h3>端末の撤去</h3><p>権限を持つ担当者がDNSFilterの正式な撤去方法に従います。端末側の保護解除・通信・代替対策を確認してから整理します。登録だけを先に削除しません。</p>
    <h3>業務サイトが開けない</h3>${steps('会社名、端末名、URL、発生日時、ブロック画面、業務上必要な理由を収集します。','安全性を評価し、必要な承認後に対象顧客のPolicy（保護設定）だけを変更します。','対象URLの確認結果と変更内容を記録します。')}
    ${note('顧客個別の依頼にUniversal List（全顧客共通設定）を使用しません。すべての許可依頼を承認するわけではありません。')}
    <p>${link('https://help.dnsfilter.com/hc/en-us/articles/1500008111381-Create-Allow-and-Block-Lists','DNSFilter公式：許可・遮断リスト')} ／ ${link('https://help.dnsfilter.com/hc/en-us/articles/34957633714707-Uninstall-Windows-Roaming-Client-v2-0-1-or-higher','Windows端末の撤去')}</p>`,
  },
  {
    id:'contract', title:'契約変更・請求・解約を処理する', description:'料金・契約とDNSFilterの仕入・割当を分けて管理',
    body:`<h3>通常の台数変更は契約変更不要</h3><p>申込時の導入予定台数は見積・準備用です。顧客月額料金は基本料金と実際の課金対象利用台数で計算します。</p>
    <div class="sg-guide-example"><strong>例：導入予定20台 → 実際の利用23台</strong><p>通常の追加3台は契約変更不要です。実際の課金対象利用台数を確認し、契約条件に基づいて請求します。</p></div>
    <p>プランなど契約内容自体の変更は、内容・適用日を合意して手続きします。受付と適用完了は区別します。正式な集計日、対象端末、月中精算、金額は個別契約・請求案内によります。</p>
    <h3>解約から停止まで</h3>${steps('解約条件、終了日、撤去日、精算を契約窓口と確認します。','全端末の撤去・通信・代替保護・関連サービス・仕入課金への影響を確認後、権限のある担当者がDNSFilterの顧客削除手続きを行います。','次の「削除済み顧客の利用を停止する」に従ってSecure Guardの利用停止を確認します。','正式な契約・請求終了は別途確認します。')}
    ${note('顧客の契約・請求とDNSFilterの仕入契約・割当は別管理です。参照値の転記、0台表示、画面からの非表示だけでは契約・請求は終了しません。')}`,
  },
  {
    id:'suspend', title:'削除済み顧客の利用を停止する', description:'DNSFilter削除済みの顧客だけを手動で停止',
    body:`${steps('DNSFilter管理画面で、対象顧客が削除済みであることを確認します。','Secure Guardの「再同期」を押し、「連携要確認・停止済み顧客」を開きます。','対象会社名と「DNSFilter側に存在しません（要確認）」を確認して「利用停止」を押します。','確認画面を読み、対象顧客が正しければ実行します。')}
    ${figure('admin_review','連携要確認・停止済み顧客の表示と利用停止ボタン','要確認の顧客と停止済みの顧客は別の状態です。')}
    ${result('対象顧客に「停止済み（履歴保持）」と表示されます。再同期・監査履歴で確認します。顧客情報は削除されず、顧客側の利用が停止します。')}
    ${note('同期失敗・存在確認不能・対象が再出現した場合は停止しません。結果不明時は同じ操作を繰り返さず、再同期と監査履歴で確認します。契約・請求終了は別手続きです。')}`,
  },
  login,
  {
    id:'support', title:'困ったとき・監査履歴を確認する', description:'同期エラー・招待・ログインの問題',
    body:`<dl class="sg-guide-dl"><dt>顧客が表示されない</dt><dd>DNSFilterの登録・所属・同期件数を確認します。</dd><dt>顧客情報が取得できない</dt><dd>顧客名、発生時刻、表示されたエラーを確認します。</dd><dt>ログインできない</dt><dd>登録メール、認証方式を確認し、バックアップコードまたは既定の本人確認・復旧手順を使用します。</dd><dt>操作結果が不明</dt><dd>繰り返し実行せず、一覧と監査履歴を確認します。</dd></dl>
    <h3>監査履歴を見る</h3>${steps('全体管理の「監査履歴」を開きます。','日時、顧客名、操作、結果を確認します。')}
    <p>「作成結果不明の復旧」は通常操作ではありません。承認済み手順に従い、DNSFilterで確認済みのOrganization IDだけを使用します。</p>
    ${note('担当者への連絡には会社名・発生日時・操作・エラー表示を添えます。他顧客情報や秘密情報を含めません。')}`,
  },
];
const customerSections: Section[] = [
  {
    id:'start', title:'初めて利用する', description:'招待メールからアカウントを登録',
    body:`${steps('ご契約時の担当窓口から届いた招待メールを開きます。','メールのリンクから「ご利用開始」画面を開きます。','ご自身のパスワード（12文字以上）を入力し、「利用を開始する」を押します。')}
    ${figure('accept','ご利用開始画面のパスワード入力欄と利用を開始するボタン','招待を受けたご本人が登録します。')}
    <p>次に<a href="#login">本人確認（認証コード）の初回設定</a>を行います。社内担当者から指定された保護用ソフトを端末に導入したら、ご利用状況を確認します。</p>
    ${note('招待メールは本人だけが使用してください。届かない場合は迷惑メールフォルダーも確認し、担当窓口へご連絡ください。')}`,
  },
  login,
  {
    id:'overview', title:'パソコンやスマートフォンの保護状況を見る', description:'端末が守られているか確認する',
    body:`<h3>画面上の数字の見方</h3>
    ${figure('customer_metrics','登録端末数、保護中、その他・状態未確認、登録Site数の表示','例：登録3台のうち2台が保護中、1台は状態未確認。')}
    <dl class="sg-guide-dl"><dt>登録端末数</dt><dd>保護用ソフトの登録が確認できる端末の数です。請求台数とは別です。</dd><dt>保護中</dt><dd>取得した情報で保護中と確認できた台数です。</dd><dt>その他・状態未確認</dt><dd>保護中と確認できなかった端末です。直ちに感染や故障を意味しません。</dd><dt>登録Site数</dt><dd>本社・支店などの登録済み端末グループ数です。</dd></dl>
    <h3>特定の端末を調べる</h3>
    ${steps('複数の会社を利用している場合は画面上部で対象を選びます。','「情報を更新」を押して最終取得日時を確認します。','「端末検索」に端末名などを入力し、該当する端末の「表示」を押します。')}
    ${figure('customer_devices','端末検索、詳細ボタン、選択した端末の情報','例：SAMPLE-PC-01の詳細を表示。')}
    ${result('端末名と拠点、保護用ソフトの状態を確認できます。')}
    ${note('情報は取得時点のもので、現在のリアルタイム状態ではありません。見つからない、保護中にならない、取得できない場合は社内担当者または契約窓口へご相談ください。取得失敗と0台は異なります。')}`,
  },
  {
    id:'devices', title:'端末を追加・入替・撤去する', description:'新しいパソコンを保護する／古い端末を整理',
    body:`<h3>新しい端末を追加する</h3>${steps('Windows、Mac、スマートフォンなどの種類・台数・希望日を、社内の担当者またはご契約時の窓口へ伝えます。','契約の対象・料金の扱いを確認し、案内された対象端末用の保護ソフトと導入手順を使用します。必要な管理者権限や端末管理ソフトは導入担当者が対応します。','通常の通信ができることを確認し、<a href="#overview">保護状況</a>で登録・保護を確認します。')}
    <h3>端末を入れ替える・廃棄する</h3><p>旧端末と新端末の名前、予定日を担当者へ伝え、撤去・新規導入の日程を調整します。現在は顧客管理画面から端末の削除を行う運用ではありません。</p>
    ${note('自己判断で保護ソフトの停止・削除や、インターネットの名前解決設定（DNS）の変更をすると、保護や通信に影響する場合があります。通常の台数増減は契約変更不要ですが、料金は実際の課金対象利用台数に応じて変わります。')}`,
  },
  {
    id:'users', title:'管理画面の利用者を追加・変更する', description:'社内管理者向け：招待・権限・退職時の停止',
    body:`<p>管理者権限の方だけが利用者の招待・権限変更・停止を行えます。閲覧者・運用者の画面は一部異なります。</p>
    <h3>利用者を招待する</h3>${steps('ご利用状況の「利用者管理」を開きます。','招待する方のメールアドレスと権限を選びます。','「招待する」を押し、「利用者を更新」で状態を確認します。本人にはメールから登録を完了してもらいます。')}
    ${figure('customer_users','利用者管理の権限、利用停止などの操作ボタンと招待欄','管理者権限の方の画面例です。')}
    <dl class="sg-guide-dl"><dt>閲覧者</dt><dd>保護状況の確認が中心。</dd><dt>運用者</dt><dd>日常運用の担当者。</dd><dt>管理者</dt><dd>利用者招待・権限管理を行う責任者。</dd></dl>
    ${result('利用者一覧に招待・登録待ち（pending）が表示され、登録完了で有効（active）になります。')}
    <h3>権限を変更する</h3>${steps('対象者のメールアドレスを確認します。','権限を選び直し、「権限を保存」を押します。','更新後の権限を確認します。')}
    <h3>退職・異動した方を停止する</h3>${steps('対象者のメールアドレスを確認し、「利用を停止」を押します。','確認画面で対象者を確認して実行します。','一覧で停止（revoked）を確認します。')}
    ${note('最後の管理者は停止できません。管理者を2〜3名登録しておくことを推奨します。利用者の停止は端末の保護解除や契約の解約ではありません。結果が不明なときは繰り返し操作しません。')}`,
  },
  {
    id:'blocked', title:'Webサイトが開けない・ブロックされた', description:'安全に対応を依頼する',
    body:`<p>危険なサイトや保護方針で制限されたサイトが遮断されることがあります。必要な業務サイトが開けない場合は、自己判断で保護を解除しないでください。</p>
    ${steps('ブロック画面の内容を確認し、可能なら画像を保存します。','会社名、端末名、URL、発生日時、業務上必要な理由を社内担当者へ伝えます。','必要に応じて担当窓口に相談します。安全性の確認後、対応方針が案内されます。')}
    ${note('顧客管理画面ではサイトの許可・遮断を変更できません。すべての許可依頼が承認されるとは限りません。')}`,
  },
  {
    id:'contract', title:'ご契約・料金・台数変更・解約のご案内', description:'申込台数と毎月の料金・契約手続き',
    body:`<h3>毎月の料金はどう決まる？</h3><p>月額料金は<strong>会社単位の基本料金 ＋ 実際の課金対象となる利用台数に応じた料金</strong>で計算します。申込時には導入予定台数をお知らせください。予定台数分を固定購入する契約ではありません。</p>
    <div class="sg-guide-example"><strong>例：導入予定20台、実際の利用23台</strong><p>通常の3台追加に契約変更は不要です。課金対象となる実際の利用台数に応じて料金が変わります。</p></div>
    <p>実際の単価、対象端末、集計日、初月・解約月の精算、契約期間・支払方法は契約書・申込書・請求案内をご確認ください。この管理画面には確定請求台数や請求額は表示されません。</p>
    <h3>台数を増やす・減らす</h3>${steps('端末の種類・台数・希望日を整理し、<a href="#devices">端末の追加・撤去手順</a>に従います。','導入や撤去後にご利用状況を確認します。')}
    <h3>プラン・契約内容を変えたい</h3><p>契約窓口に変更希望を連絡し、内容・適用日・料金の案内を確認して手続きを行います。</p>
    <h3>請求について確認したい</h3><p>会社名、対象の請求月、請求書番号（分かる場合）、確認したい項目を契約窓口へお伝えください。登録端末数と確定請求台数は必ずしも同じではありません。</p>
    <h3>解約したい</h3>${steps('ご契約の契約期間・解約条件を確認します。','会社名、希望終了日、対象端末数を契約窓口へ連絡します。','終了日・精算・端末撤去方法を確認して日程を調整します。','案内に従い撤去し、通信や代替保護を確認します。')}
    ${note('利用者の停止、端末の撤去、ログアウトだけでは契約変更・解約になりません。料金・受付期限を含む個別契約の条件を優先します。')}`,
  },
  {
    id:'recovery', title:'ログインできない・認証方法を変更したい', description:'認証コードが使えない場合の復旧',
    body:`<h3>まず自分で確認する</h3>${steps('登録メールとパスワード、認証アプリを確認します。','メール認証の場合は迷惑メールも確認し、必要なら「メール認証コードを再送する」を押します。','認証アプリやメールが使えない場合は認証画面のバックアップコード欄に保管済みのコードを入力し、「コードを使ってMFAを再登録」を押して案内に従います。')}
    <h3>社内の別の管理者に手伝ってもらう</h3>${steps('社内管理者が「利用者管理」で対象者のメールアドレスを確認し、許可された対象の「MFAを再設定」を押します。','管理者自身の6桁の認証コードで本人確認します。対象者のコードではありません。','再設定後、対象者が画面に従って認証方法を登録し直します。既存ログインは無効になります。')}
    ${figure('customer_reset','MFAの再設定の対象者と管理者の認証コード入力欄','対象者を確認してから管理者本人の認証を行います。')}
    ${note('バックアップコードがなく、社内にもログインできる管理者がいない場合は契約窓口にご相談ください。結果不明時は同じ操作を繰り返さないでください。')}`,
  },
  {
    id:'contact', title:'お問い合わせ・困ったとき', description:'どこに相談するか／伝える情報',
    body:`<dl class="sg-guide-dl"><dt>端末・保護状態・通信</dt><dd>社内の導入担当者または担当窓口へ。</dd><dt>ログイン・認証・権限</dt><dd>社内管理者へ。解決できなければ契約窓口へ。</dd><dt>料金・請求・契約・解約</dt><dd>ご契約時に案内された窓口へ。</dd></dl>
    <h3>ご連絡時にお知らせいただきたいこと</h3><ul><li>会社名、端末名（端末の問題の場合）</li><li>発生日時、操作した内容、画面に表示されたメッセージ</li></ul>
    ${note('パスワード、認証コード、登録キー、バックアップコードを送らないでください。画面を共有する場合も隠してください。')}`,
  },
];
function manualPage(title: string, intro: string, backPath: string, backText: string, sections: Section[]): string {
  const index = sections.map(({ id, title: name, description }) =>
    `<li><a href="#${id}"><strong>${name}</strong><span>${description}</span></a></li>`).join('');
  const content = sections.map(({ id, title: name, body }) =>
    `<section class="card sg-manual-section" id="${id}" aria-labelledby="${id}-heading"><h2 id="${id}-heading">${name}</h2>${body}<p class="sg-manual-top"><a href="#manual-index">やりたいこと一覧へ戻る</a></p></section>`).join('');
  return `<!doctype html>
<html lang="ja">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} | atLIB Secure Guard</title><link rel="stylesheet" href="/css/style.css"></head>
<body><main class="page sg-manual-page sg-guide-v2">
<header class="sg-manual-header"><div><p class="sg-home-brand">atLIB Secure Guard</p><h1>${title}</h1></div><a class="btn btn-secondary" href="${backPath}">${backText}</a></header>
<p>${intro}</p>
<p class="sg-guide-source">画面例は実際のSecure Guard画面をサンプルデータで表示したものです。枠で囲んだ箇所が操作の目安です。スマートフォンでは画像を横にスクロールできます。画像は操作ボタンではありません。</p>
<nav class="card sg-manual-index" id="manual-index" aria-label="目次"><h2>やりたいことから探す</h2><ul class="sg-guide-index">${index}</ul></nav>
${content}
<p><a class="btn btn-secondary" href="${backPath}">${backText}</a></p>
</main></body></html>`;
}
const adminManual = manualPage('全体管理者マニュアル', 'atLIBの運用担当者向け。顧客登録、利用状況の確認、契約・日常運用の手順を選んでください。', '/secure-guard-admin.html', '全体管理へ戻る', adminSections);
const customerManual = manualPage('ご利用ガイド', 'はじめての方も、社内の管理者の方も。操作したいことや契約のお手続きを選んでください。', '/secure-guard-home.html', 'ご利用状況へ戻る', customerSections);

function noStore(_req: Request, res: Response, next: NextFunction): void {
  res.set('Cache-Control', 'private, no-store');
  next();
}

export function registerSecureGuardManualPages(app: Express, identity: SecureGuardIdentityService, repo: SecureGuardRepo): void {
  const requireIdentity = requireSecureGuardIdentity(identity);
  app.get('/secure-guard-admin-manual.html', noStore, requireIdentity, requireMspAdmin(repo), (_req, res) => {
    res.type('html').send(adminManual);
  });
  // This guide contains no customer data. All active customer roles may read it;
  // the existing Membership checks still govern every actual customer operation.
  app.get('/secure-guard-customer-manual.html', noStore, requireIdentity, async (req, res) => {
    try {
      const memberships = await repo.listActiveMemberships(req.secureGuardUserId!);
      if (!memberships.length) { res.status(403).json({ error: 'CUSTOMER_SCOPE_DENIED' }); return; }
      res.type('html').send(customerManual);
    } catch {
      res.status(503).json({ error: 'CUSTOMER_MANUAL_UNAVAILABLE' });
    }
  });
}
