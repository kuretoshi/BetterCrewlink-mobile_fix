# 同じスマートフォンでAmong Usと通話を使う

Android・iOSのアプリ版にバックグラウンド通話の実装を追加しました。実機でのAmong Us併用は未検証です。Web版のバックグラウンド動作はブラウザに依存します。

## 接続の手順

1. 同じロビーのPCで、対応するBetterCrewLinkのMobile Hostを有効にします。
2. スマートフォンでAmong Usのロビーに入り、ロビーコードとプレイヤー名を確認します。
3. 本アプリを前面に開き、マイクを許可して接続します。Androidの通知も許可してください。
4. 接続済み画面になってからAmong Usへ切り替えます。本アプリをアプリ一覧から終了させないでください。
5. 終了時は本アプリの「切断」を押します。Androidでは通話通知からも切断できます。

スマートフォンだけでAmong Usの位置情報を取得する機能はありません。PCのMobile Hostは引き続き必要です。ゲームのバージョンにホスト側が対応している必要があります。

## Android

マイク権限の取得後、アプリが前面にある間に`microphone`型フォアグラウンドサービスを開始します。サービス開始の成功を待って通話を初期化します。従来のCordova BackgroundModeへの依存を外し、接続中は通知とCPUの部分WakeLockを維持します。切断時はサービス・通知・WakeLockを解放します。サービスはプロセス終了後にマイクを自動再開しません。

通知のマイク・音声ミュート、切断操作が利用できます。オーバーレイは任意です。メーカー独自の省電力機能で止まる端末では、アプリ情報の電池設定でバックグラウンド動作を許可して再確認してください。

## iOS（試験実装）

マイク・WebRTCのピア接続・データチャネル・受信音声の再生をSwift側のWebRTCへ移しました。接続中は`AVAudioSession`の`playAndRecord` / `voiceChat`を利用し、ゲーム音と共存する設定にしています。切断時にセッションを終了します。WebRTCバイナリは[stasel/WebRTC](https://github.com/stasel/WebRTC)の158.0.0に固定しています。

距離・会議・死亡・壁・役職による可聴判定、プレイヤー別音量とミュートは既存の共通ルールで計算し、ネイティブの音量へ反映します。左右の定位、Web Audioのボイスエフェクトとフィルタ、NoSの録音再生・残響、手動マイクゲイン・感度ゲートは未対応です。ノイズ抑制などの入力処理設定は再接続後に反映します。通話中のWebViewマイクテストは使えません。

シグナリング・ゲーム情報受信・近接判定は引き続きWebView側です。iOS 17以降は公開APIの`inactiveSchedulingPolicy = .none`を通話中だけ設定しますが、このAPIはバックグラウンドでのJavaScript継続を保証するものではありません。ネイティブ側はゲーム情報が3秒以上更新されなくなった場合、送受話を消音します。古い位置・死亡状態で話し続けることを防ぐためです。復帰後は新しいゲーム情報で音声を戻します。

したがって、ネイティブ音声の追加だけで同一端末のAmong Us併用を検証済みとは扱えません。実機でゲーム情報受信が止まる場合は、シグナリング・ゲーム情報の受信と判定もネイティブへ移す追加対応が必要です。iOSのオーバーレイはありません。

## 実機で確認する項目

- Android・iPhoneのそれぞれで、前面での双方向通話を確認する。
- Among Usへ切り替え、2分・10分以上、双方から話せることを確認する。
- タスク中の距離、会議、生存／死亡、ロビー復帰で可聴状態が変わることを確認する。
- 他プレイヤーの参加・退出、ホスト変更、Wi-Fi切替から復帰できることを確認する。
- Bluetooth接続・切断、着信・通話終了、画面ロックを確認する。
- 接続途中の切断・素早い再接続でマイクやサービスが残らないことを確認する。
- 通話切断後にマイク表示・Androidの通知が消えることを確認する。
- iOSではホストからのゲーム情報を止め、3秒後に双方の音声が消えること、更新再開後に戻ることを確認する。

## 根拠

- [Android: microphone型フォアグラウンドサービス](https://developer.android.com/develop/background-work/services/fgs/service-types#microphone)
- [Apple: Background Modes](https://developer.apple.com/documentation/bundleresources/information-property-list/uibackgroundmodes)
- [Apple: inactiveSchedulingPolicy](https://developer.apple.com/documentation/webkit/wkpreferences/inactiveschedulingpolicy-swift.property)
- [WebKit: WKWebViewのバックグラウンドマイクの課題](https://bugs.webkit.org/show_bug.cgi?id=233419)
