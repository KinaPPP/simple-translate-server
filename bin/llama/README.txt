このフォルダに、llama.cpp の CPU版 llama-server を置いてからビルドします。

1. https://github.com/ggml-org/llama.cpp/releases を開く
2. 最新版の「Assets」から、名前に win と cpu と x64 が入っている zip をダウンロードする
3. zip の中から、次のファイルだけをこのフォルダにコピーする
   - llama-server.exe
   - 同じ場所にある .dll ファイル一式（llama-server.exe だけでは動きません）
   - LICENSE（llama.cpp は MIT ライセンスです）
4. このフォルダに VERSION.txt を作り、リリースの番号（例：b7123）を1行で書いておく
   （管理画面の設定タブに表示されます。どの版を配ったか後から確かめるためです）

※ インストーラーに入るのは llama-server.exe・.dll・LICENSE・VERSION.txt だけです。
   rpc-server.exe など、zip に入っている他のプログラムは入りません。
※ llama.cpp にセキュリティ修正が出たら、新しい版に置き換えてビルドし直してください。
