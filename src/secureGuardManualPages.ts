import type { Express, Request, Response, NextFunction } from 'express';
import { requireMspAdmin, requireSecureGuardIdentity } from './middleware/secureGuardAuth';
import type { SecureGuardIdentityService } from './services/secureGuardIdentityService';
import type { SecureGuardRepo } from './services/secureGuardRepo';

// These are fixed operator guides, not templates for user-provided data.
// Keep them outside public/ so legacy express.static cannot bypass authorization.
type Section = { id: string; title: string; body: string };

const commonLogin: Section = {
  id: 'login',
  title: 'ログイン・多要素認証（MFA）',
  body: `<ol>
    <li>ログイン画面を開き、登録済みのメールアドレスとパスワードを入力し、「ログイン」を押します。</li>
    <li>認証アプリまたはメールで受け取った6桁の認証コードを入力し、「認証してログイン」を押します。</li>
    <li>初回登録などで認証方式の選択が表示されたら、認証アプリ（推奨）またはメール認証を選択します。認証アプリの場合は画面のQRコードを読み取り、アプリで表示されたコードを入力します。QRコードを読み取れない場合は表示された登録キーを使います。</li>
    <li>バックアップコード10個が表示されたら、すべてを安全な場所に保管し、「保存しました・利用を開始する」を押します。各コードは1回限りで、画面を閉じると再表示できません。</li>
    <li>利用終了時はホーム画面の「ログアウト」を押します。</li>
  </ol>
  <p class="sg-manual-note">MFAは、パスワードに加えて本人だけが利用できる認証コードでログインを保護する仕組みです。パスワード、認証コード、登録キー、バックアップコードを他人に伝えないでください。</p>`,
};

const adminSections: Section[] = [
  {
    id: 'roles', title: '最初に確認すること：2つの管理画面',
    body: `<p>日常の顧客管理・招待・監査はSecure Guard、実際の保護設定とライセンス設定はDNSFilterで行います。</p>
    <div class="sg-manual-columns"><div><h3>Secure Guardで行う</h3><ul>
      <li>顧客一覧と連携状況の確認</li><li>初期管理者の招待・利用者一覧の確認</li><li>Site一覧、割当数の転記、利用数・超過の確認</li><li>超過対応の記録、監査履歴の確認</li>
    </ul></div><div><h3>DNSFilterで行う</h3><ul>
      <li>顧客（Organization）登録・契約プラン・実際の割当数の変更</li><li>Siteの作成・変更、導入用インストーラーの取得</li><li>フィルタリング、許可・遮断リスト、ブロック画面の設定</li><li>端末の設定・撤去、DNS通信ログ・仕入請求の確認</li>
    </ul></div></div>
    <p>Organizationは顧客企業、Siteは拠点や端末をまとめる単位、Agentは端末に入れる保護用ソフトです。</p>
    <p><a href="https://app.dnsfilter.com/login" target="_blank" rel="noopener noreferrer">DNSFilter管理画面を開く（権限を持つ責任者のみ）</a></p>`,
  },
  commonLogin,
  {
    id: 'onboarding', title: '新しい顧客を登録する',
    body: `<h3>準備する情報</h3><ul><li>顧客の正式名称・契約プラン・導入予定台数・利用開始予定日</li><li>初期管理者の氏名とメールアドレス</li><li>導入対象端末の種類と台数、標準設定・必要な例外の確認</li></ul>
    <h3>1. DNSFilterで顧客と保護設定を準備</h3>
    <ol><li>全体管理画面の「新規顧客登録（DNSFilter）」を押し、DNSFilterへログインします。</li>
    <li>MSPのOrganization管理で対象顧客を追加します。対象名とMSP所属を確認します。該当する契約方式ではMSPのSubscriptionsで顧客を検索し、編集画面のPlan Type（プラン）とLicense Count（割当数）を導入予定台数・必要な利用枠に合わせて保存します。顧客への請求台数とは区別します。画面構成が異なる場合は公式ガイドまたは契約担当者に確認します。</li>
    <li>対象顧客のSiteを作成し、承認済みのatLIB標準フィルタリング設定・ブロック画面を適用します。既存の顧客を誤って編集しないよう、選択中のOrganizationを確認します。</li>
    <li>対象顧客・Site用のインストーラーや導入情報を取得し、承認済みの方法で顧客に案内します。導入情報を他の顧客へ流用しません。</li></ol>
    <p>公式操作ガイド：<a href="https://help.dnsfilter.com/hc/en-us/articles/1500008111521-MSP-Organization-management" target="_blank" rel="noopener noreferrer">顧客管理</a> ／ <a href="https://help.dnsfilter.com/hc/en-us/articles/43809316077715-Sales-managed-MSP-subscription-management" target="_blank" rel="noopener noreferrer">プラン・割当管理（該当契約の場合）</a></p>
    <h3>2. Secure Guardに顧客を取り込む</h3>
    <ol><li>全体管理画面を開くか、ブラウザーを再読み込みします。</li><li>顧客一覧の同期結果（新規・既存・失敗・要確認）を確認します。</li><li>対象顧客を選択し、「顧客詳細」でSiteと連携状態を確認します。</li><li>「DNSFilter管理画面の割当数（参照用）」に確認した数字を入力し、「割当数を転記」を押します。</li></ol>
    <p class="sg-manual-note">同じ顧客は重複登録しません。同期失敗時は既存一覧と監査履歴を確認し、画面の「再同期」を使用します。要確認の顧客は勝手に再作成・削除しないでください。</p>`,
  },
  {
    id: 'invitation', title: '顧客の初期管理者を招待する',
    body: `<ol><li>顧客一覧から対象顧客を選び、「顧客詳細」の顧客名を確認します。</li><li>右側の「管理者招待・利用者」で初期管理者のメールアドレスを確認して入力します。</li><li>「初期管理者を招待」を押します。招待結果と利用者一覧を確認します。</li><li>顧客には招待メールからパスワード・MFAを登録してもらい、ログインと保護状態を確認してもらいます。</li></ol>
    <p>利用者一覧の状態は、pending（招待・登録待ち）、active（有効）、revoked（利用停止）です。招待受付の成功は、メール到達や本人の登録完了を保証するものではありません。</p>
    <p class="sg-manual-note">初期管理者は1社の初回管理者です。追加管理者は顧客管理画面から招待してもらいます。配送結果不明・登録できない場合は再送を繰り返さず、監査履歴と利用者の状態を確認してから所定の復旧手順に従います。</p>`,
  },
  {
    id: 'licenses', title: 'ライセンス利用状況と超過対応',
    body: `<ol><li>顧客を選択し、DNSFilterの割当数と同じ数字が「割当数（参照用）」に記録されているか確認します。</li><li>「使用数・超過を確認」を押します。</li><li>判定がOKの場合は取得できた利用数が参照用割当数以下です。OVERAGEは超過、UNKNOWNは判定不能です。</li><li>未解消の超過記録が表示された場合、「ライセンス超過への対応」で「不要な端末を整理する」または「割当ライセンス数を増やす」を選び、対応メモを添えて「対応内容を記録」を押します。</li><li>顧客と対応方針を確認します。実際の割当変更が必要な場合はDNSFilterで実施し、Secure Guardの参照用割当数も更新します。</li></ol>
    <p class="sg-manual-note">割当数の転記・対応記録は社内管理用です。DNSFilterの設定、顧客契約、請求額を変更しません。UNKNOWNや定期監視の未稼働時には超過なしとは判断できません。登録端末数だけで請求台数を確定せず、課金対象となる実際の利用台数と正式な請求情報を確認してください。</p>
    <p>「対応状況を更新」は保存済み超過記録を読み直す操作です。定期監視とSlack通知は、稼働が運用担当者により確認されている場合に限り利用します。</p>`,
  },
  {
    id: 'operation', title: '端末の追加・入替・撤去とサイト許可依頼',
    body: `<h3>端末を追加・入れ替える場合</h3><ol><li>対象顧客、端末の種類、追加・撤去予定台数を確認し、必要な割当数と実際の利用台数への影響を確認します。通常の端末増減のたびに顧客との契約変更は行いません。</li><li>対象顧客のSiteに対応する導入情報をDNSFilterで取得して案内します。</li><li>導入後、対象顧客の管理画面で正しいSiteと保護状態を確認します。</li></ol>
    <h3>端末を撤去する場合</h3><p>現行運用ではSecure GuardからDNSFilterの端末変更を行いません。権限を持つ担当者が、DNSFilterの正式なアンインストール手順に従って撤去し、端末の名前解決・インターネット接続が正常なことを確認します。登録だけを先に削除しないでください。</p>
    <h3>業務サイトがブロックされた場合</h3><ol><li>顧客名、対象端末、URL、発生日時、ブロック画面、業務上の必要性を確認します。</li><li>危険性を評価し、必要な担当者の判断を得て対象顧客のPolicyを変更します。全顧客に影響するUniversal Listを個別依頼に使わないでください。</li><li>対象サイトだけを確認し、変更内容と確認結果を所定の対応記録に残します。</li></ol>
    <p>公式操作ガイド：<a href="https://help.dnsfilter.com/hc/en-us/articles/1500008111381-Create-Allow-and-Block-Lists" target="_blank" rel="noopener noreferrer">許可・遮断リスト</a> ／ <a href="https://help.dnsfilter.com/hc/en-us/articles/34957633714707-Uninstall-Windows-Roaming-Client-v2-0-1-or-higher" target="_blank" rel="noopener noreferrer">Windows端末の撤去</a></p>`,
  },
  {
    id: 'contract', title: '契約変更・請求・解約',
    body: `<ul><li>申込時の導入予定台数は見積・導入準備用で、固定の購入台数ではありません。顧客への月額請求は基本料金と実際の課金対象利用台数に応じて計算します。通常の端末増減のたびに契約変更は不要です。集計日・課金対象・月中の精算は申込書・個別契約・請求案内で確認し、未確定の条件で自動課金しません。プラン等の契約変更では内容・適用日を合意し、変更依頼と適用完了を区別します。</li><li>契約・顧客請求とDNSFilterの仕入契約・割当を別々に管理します。Secure Guardの参照値転記はどちらの契約も変更しません。</li><li>解約時は契約条件・終了日・端末撤去日を確認し、保護解除後の通信と代替対策を確認します。</li><li>DNSFilter側の顧客削除は全端末の撤去と関連サービス・課金への影響を確認したうえで、権限を持つ責任者が所定手順で実施します。Secure Guardの顧客一覧を同期すると、DNSFilter側に存在しない顧客は「連携要確認・停止済み顧客」に移ります。DNSFilterで削除済みであることを確認し、対象顧客の「利用停止」を押して確認します。利用を停止しても顧客情報・監査履歴は保持します。同期や停止結果が不明な場合は、再同期と監査履歴を確認します。契約・請求終了は別途確認します。</li></ul>
    <p class="sg-manual-note">解約・顧客削除は自動ではありません。顧客一覧から見えなくなったことや端末数が0になったことだけでは、契約終了・課金停止を判断しません。</p>`,
  },
  {
    id: 'support', title: 'トラブル対応・監査履歴',
    body: `<ul><li><strong>ログインできない：</strong> ログインURL、登録済みメール、認証手段、表示メッセージを確認します。バックアップコードでの再登録、または既定の本人確認・復旧手順を使用します。</li><li><strong>顧客が表示されない：</strong> DNSFilterでの登録・MSP所属と同期結果を確認します。既存連携は安易に変更しません。</li><li><strong>顧客詳細が取得できない：</strong> 対象顧客・時刻・エラー表示を記録し、管理画面や通信・連携状況を確認します。</li><li><strong>操作結果が不明：</strong> 同じ操作を繰り返さず、一覧と「監査履歴」で結果を確認します。</li></ul>
    <p>全体管理画面の「監査履歴」を開くと、日時・顧客名・操作・結果を確認できます。「作成結果不明の復旧」は通常操作ではありません。承認済みの復旧手順に従い、DNSFilterで確認済みのOrganization IDのみを使用します。</p>
    <p>担当者への連絡には顧客名、発生日時、操作名、画面に表示されたエラーを添えます。秘密情報や他顧客の情報を含めないでください。</p>`,
  },
];

const customerSections: Section[] = [
  {
    id: 'start', title: 'ご利用開始までの流れ',
    body: `<ol><li>atLIBまたはご契約時の担当窓口から、利用開始と対象端末についての案内を受け取ります。</li><li>招待メールを開き、案内されたリンクから「ご利用開始」画面を開きます。</li><li>個人用パスワード（12文字以上）を登録し、「利用を開始する」を押します。</li><li>画面の案内に沿って多要素認証（MFA）を設定します。認証方式とバックアップコードの扱いは次の項目をご確認ください。</li><li>社内の導入担当者から指定された保護用ソフトを端末に導入し、ご利用状況画面で確認します。</li></ol>
    <p class="sg-manual-note">招待メールのリンクは本人だけが使用してください。届かない場合は迷惑メールフォルダーもご確認のうえ、担当窓口にご連絡ください。</p>`,
  },
  commonLogin,
  {
    id: 'overview', title: 'ご利用状況画面の見方',
    body: `<p>ログイン後の「ご利用状況」では、ご自身が利用権限を持つ会社・組織の端末の保護状況を確認できます。複数組織を利用している場合は、画面上部で対象の企業・組織を選びます。</p>
    <dl class="sg-manual-definitions"><dt>登録端末数</dt><dd>保護用ソフトの登録が確認できる端末の数です。申込時の予定台数や確定請求台数とは異なる場合があります。</dd>
    <dt>保護中</dt><dd>取得した情報で保護中と確認できる端末の数です。</dd><dt>その他・状態未確認</dt><dd>保護中と確認できない、または状態が不明な端末です。直ちに感染や故障を意味するものではありません。</dd><dt>登録Site数</dt><dd>拠点など、登録済みの端末グループの数です。</dd></dl>
    <h3>特定の端末を確認する</h3>
    <ol><li>「情報を更新」を押し、取得日時を確認します。</li><li>「端末検索」に端末名、Site（拠点などのグループ）や状態を入力します。</li><li>一覧の対象端末の詳細を開き、端末名、Site、保護用ソフトの状態を確認します。</li><li>情報を取得できない、端末が見つからない、保護中にならない場合は社内管理者または担当窓口へ連絡します。</li></ol>
    <p>表示は取得時点の情報です。0件表示と取得失敗は異なります。</p>`,
  },
  {
    id: 'users', title: '利用者の招待・権限変更（管理者向け）',
    body: `<p>管理者権限がある方は、自社の利用者を管理できます。「管理者」は利用者の招待や権限管理ができ、「運用者」は日常運用、「閲覧者」は状況確認が中心です。権限により表示される操作は異なります。</p>
    <h3>利用者を追加する</h3>
    <ol><li>ご利用状況画面の「利用者管理」を開きます。</li><li>招待する方のメールアドレスを入力します。</li><li>必要な権限（閲覧者・運用者・管理者）を選び、「招待する」を押します。</li><li>「利用者を更新」で状態を確認します。招待を受けた方はメールから登録を完了します。</li></ol>
    <h3>権限を変更する</h3>
    <ol><li>一覧から対象者のメールアドレスを確認します。</li><li>権限を選び直し、「権限を保存」を押します。</li><li>更新後の権限を確認します。</li></ol>
    <h3>退職・異動した方の利用を停止する</h3>
    <ol><li>対象者を確認し、「利用を停止」を押します。</li><li>確認画面を読み、対象者が正しければ実行します。</li><li>利用者一覧で停止（revoked）を確認します。</li></ol>
    <p class="sg-manual-note">最後の管理者は停止できません。複数名の管理者（2〜3名を推奨）を登録し、退職・異動に備えてください。利用者の停止は、端末の保護解除やサービスの解約ではありません。</p>`,
  },
  {
    id: 'recovery', title: 'ログインできない・MFAを再設定する',
    body: `<h3>ご自身で復旧する</h3><ul><li>入力したメールアドレスとパスワード、認証アプリまたは登録メールを確認します。</li><li>メール認証の場合は迷惑メールフォルダーも確認し、必要に応じて画面の「メール認証コードを再送する」を利用します。</li><li>認証アプリやメールが使えない場合、ログイン時の認証画面に表示される復旧欄へ保管済みのバックアップコードを入力し、「コードを使ってMFAを再登録」を押します。画面の案内に沿って再登録してください。</li></ul>
    <h3>社内の別の管理者が支援する</h3>
    <ol><li>管理者がログインし、「利用者管理」で対象者のメールアドレスを確認します。</li><li>許可された対象の「MFAを再設定」を押します。</li><li>対象者を確認し、管理者自身の6桁の認証コードで本人確認を行います。</li><li>完了後、対象者は画面の案内に沿って再登録します。対象者の既存ログインは無効になります。</li></ol>
    <p>バックアップコードも使えない場合や、社内にログインできる管理者がいない場合は、契約時に案内された窓口へご相談ください。操作結果が不明な場合は同じ操作を繰り返さないでください。</p>`,
  },
  {
    id: 'devices', title: '端末の導入・追加・入替・撤去',
    body: `<h3>新しい端末に保護用ソフトを導入する</h3>
    <ol><li>端末の種類（Windows、Mac、スマートフォン等）と台数を社内管理者に伝えます。</li><li>利用対象となる端末か、料金の扱いを確認します。通常の端末追加に契約変更は不要です。</li><li>社内管理者・担当窓口が案内する対象端末用のインストーラーと手順を使用します。管理者権限や端末管理ソフトが必要な場合は社内の導入担当者が対応します。</li><li>導入後、通常の通信ができることを確認し、ご利用状況の「情報を更新」で端末が登録・保護されているか確認します。</li></ol>
    <h3>端末を入れ替える・廃棄する</h3><p>旧端末と新端末の名称、入替予定日を社内管理者へ連絡し、撤去と新規導入の順序を確認してください。現行の顧客管理画面から端末を削除する操作は案内していません。社内管理者または担当窓口を通じて手続きを行います。</p>
    <p class="sg-manual-note">自己判断で保護用ソフトを停止・削除したり、端末のDNS（Webサイトの名前をIPアドレスに変換する設定）を変更したりしないでください。保護を失ったり通信できなくなったりする場合があります。</p>`,
  },
  {
    id: 'blocked', title: 'Webサイトがブロックされたとき',
    body: `<p>危険なサイトや契約の保護方針で制限されるサイトへの接続は、サービスが遮断する場合があります。業務上必要なサイトが表示できない場合は、自己判断で保護を解除せず、ご相談ください。</p>
    <ol><li>ブロック画面の表示内容を確認し、可能であれば画面を保存します。</li><li>会社名、端末名、アクセスしたURL、発生日時、業務上必要な理由を社内管理者へ伝えます。</li><li>社内管理者は必要に応じて担当窓口へ確認を依頼します。安全性を確認したうえで対応方針が案内されます。</li></ol>
    <p>許可・遮断設定の変更は顧客管理画面では行えません。すべての許可依頼が承認されるとは限りません。</p>`,
  },
  {
    id: 'contract', title: 'ご契約・料金・台数変更・解約のご案内',
    body: `<h3>契約内容・料金を確認したい</h3><p>お申し込み時には導入予定台数をお知らせください。予定台数は見積・導入準備に用いるもので、固定の購入台数ではありません。月額料金は会社単位の基本料金と、実際の課金対象となる利用台数に応じて計算します。通常の端末増減のたびに契約変更の手続きは不要です。対象端末、台数の集計日、初月・解約月などの精算、契約期間、料金、支払方法は、ご契約時の申込書・契約書・請求案内をご確認ください。ご不明な点はatLIBまたはご契約時の窓口へお問い合わせください。この画面は保護状況の確認用であり、請求金額や確定請求台数は表示していません。</p>
    <h3>端末台数・契約内容を変更したい</h3><ol><li>端末を増減する場合は、端末の種類・台数・希望日を整理します。</li><li>前の端末追加・撤去の案内に従い、社内管理者や担当窓口に相談して導入・撤去を行います。実際の利用台数に応じて料金が変わります。</li><li>プランなど契約内容そのものを変更する場合は、ご契約時の窓口に依頼し、変更内容・適用日・料金の案内を確認して手続きします。</li><li>導入・撤去後に、対象端末の保護状況を管理画面で確認します。</li></ol>
    <h3>請求内容について確認したい</h3><p>会社名、対象の請求月、請求書の番号（分かる場合）、確認したい項目を契約窓口へお伝えください。管理画面の登録端末数・申込時の予定台数と確定請求台数は必ずしも同じではありません。</p>
    <h3>解約したい</h3><ol><li>契約書などで契約期間・解約条件をご確認ください。</li><li>会社名、希望する終了日、対象端末数を契約時の窓口へ連絡します。</li><li>終了日・精算・端末撤去方法の案内を確認し、社内管理者・担当窓口と日程を調整します。</li><li>案内に従って撤去し、端末の通信や代替の保護対策を確認します。</li></ol>
    <p class="sg-manual-note">画面の利用者停止、端末の撤去、ログアウトだけでは契約変更・解約にはなりません。料金・契約条件・変更や解約の受付期限は個別契約を優先します。ご不明点は手続き前にご確認ください。</p>`,
  },
  {
    id: 'contact', title: 'お問い合わせ・困ったとき',
    body: `<ul><li>端末が見つからない、保護状態が不明、通信できない：社内のIT管理者または担当窓口へ。</li><li>アカウントや権限、MFAの問題：社内管理者へ。社内で解決できなければ担当窓口へ。</li><li>請求・契約変更・解約：ご契約時に案内された窓口へ。</li></ul>
    <p>お問い合わせの際は、会社名、端末名（端末の問題の場合）、発生日時、操作の内容、表示されたメッセージをお知らせください。</p>
    <p class="sg-manual-note">パスワード、認証コード、バックアップコードは送信しないでください。画面を共有する場合もこれらを隠してください。</p>`,
  },
];

function manualPage(title: string, intro: string, backPath: string, backText: string, sections: Section[]): string {
  const index = sections.map(({ id, title: name }) => `<li><a href="#${id}">${name}</a></li>`).join('');
  const content = sections.map(({ id, title: name, body }) => `<section class="card sg-manual-section" id="${id}" aria-labelledby="${id}-heading"><h2 id="${id}-heading">${name}</h2>${body}<p class="sg-manual-top"><a href="#manual-index">目次へ戻る</a></p></section>`).join('');
  return `<!doctype html>
<html lang="ja">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} | atLIB Secure Guard</title><link rel="stylesheet" href="/css/style.css"></head>
<body><main class="page sg-manual-page">
<header class="sg-manual-header"><div><p class="sg-home-brand">atLIB Secure Guard</p><h1>${title}</h1></div><a class="btn btn-secondary" href="${backPath}">${backText}</a></header>
<p>${intro}</p>
<nav class="card sg-manual-index" id="manual-index" aria-label="目次"><h2>目次</h2><ol>${index}</ol></nav>
${content}
<p><a class="btn btn-secondary" href="${backPath}">${backText}</a></p>
</main></body></html>`;
}

const adminManual = manualPage('全体管理者マニュアル', '顧客登録から日常管理・契約変更までのatLIB社内向け手順です。', '/secure-guard-admin.html', '全体管理へ戻る', adminSections);
const customerManual = manualPage('ご利用ガイド', '初めてご利用になる方、社内管理者の方向けに、操作と契約に関する手続きをご案内します。', '/secure-guard-home.html', 'ご利用状況へ戻る', customerSections);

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
