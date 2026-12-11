# 猜歌派对

实时多人猜歌派对（测试版）。

## 一键部署到 Render

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/yz9966/guess-song-party)

Render 会读取仓库根目录的 `render.yaml`，创建免费的 Node.js Web Service。

## 当前测试版功能

- 创建房间 / 6位房间码加入
- 每个房间最多10名玩家
- 房主添加歌曲名称与可直接播放的音频网址
- 每题播放片段10秒，随后开放6秒答题
- 首位答对者获得10分并公布答案
- 房间内实时显示玩家与分数

## 测试版限制

当前房间、玩家和分数保存在服务器内存中，服务重启后会清空；尚未接入持久化数据库、全服周榜、玩家恢复码、头像和盲盒收藏。Render 免费服务空闲一段时间后会休眠，首次访问可能需要等待唤醒。

请仅添加自己有权使用、浏览器可直接播放的音频直链（例如 MP3 文件网址）；歌曲分享页通常不是音频直链。