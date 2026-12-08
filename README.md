# English Coach（SillyTavern / TauriTavern 英语陪练扩展）

自用的第三方扩展。角色的回复用 Fish Audio 读出来，先听后看；长按生词存进笔记本，你发的每句英语在后台查语法错误，定期出总结；笔记本里有卡片、听音、选择题三种复习。插件界面全英文，中文只出现在笔记本里，以及你在聊天里主动点 Translate 之后。

适用：SillyTavern 1.19.x，TauriTavern 2.5.x（扩展目录和接口与 SillyTavern 相同）。

## 安装

**TauriTavern（iPhone）**：Extensions（三个方块的图标）→ Install extension → 填 `https://github.com/yasmineli924-cmd/st-english-coach` → 安装。TauriTavern 只支持公开仓库。以后更新在扩展管理里点更新。

**SillyTavern（电脑）**：同样用 Install extension 填仓库地址；或者把整个文件夹放到 `SillyTavern/data/default-user/extensions/st-english-coach/`，然后刷新页面。

## 第一次设置

在 Extensions 面板里展开 **English Coach**：

1. **Fish Audio**：填 API key（`sk-fish-…`）和 Voice ID（声音的 reference_id）。TTS model 默认 `s3-pro`；Key 没有余额时会报 402，改选 `s3-pro-free`。点 **Test voice** 试听。
2. **关掉自带 TTS 的自动朗读**：如果 SillyTavern 自带的 TTS 开着自动朗读，会两个声音一起响。设置里出现黄色提示时，去 TTS 设置把 Auto Generation 关掉。
3. **分析模型**：先在 API 连接面板里，把你想用来分析的模型连上，点"新建连接配置"存成一个 Connection Profile；再把聊天用的连接切回来。然后在 English Coach 的 **Analysis connection profile** 里选这个配置。生词释义、语法检查、报告、翻译都走它，不影响聊天用的模型。
4. Listening、Voice input、Notebook 几组开关按需调整，默认值就是我们商量好的方案。

## 用法

**听**：角色回复生成完自动播放，只读引号里的台词（一条回复里一个引号都没有时，读去掉 `*动作*` 的全文）。默认看不到文字，只有播放条：

- **Play / Stop**：播放或停止。
- **0.75x**：慢速播放，不变调，不会重新请求 Fish Audio（音频有缓存，重听不扣费）。
- **Text**：显示英文原文，其中的中文依然隐藏。
- **文A 图标（Translate）**：原文里本来带中文就直接显示；没有中文就让分析模型翻译，译文存进聊天记录，下次点开不再花钱。

iPhone 上每次打开 App 后需要先点一下屏幕，之后才能自动出声（iOS 的限制）。

**说**：输入框右边的麦克风按钮，点一下开始录，再点一下结束，识别结果填进输入框。引擎可选 Fish Audio 或浏览器自带识别。TauriTavern 的 iOS 版目前没有申请麦克风权限，这个按钮在 iPhone 上大概率会提示被拦截；这时用 iOS 键盘自带的听写（切到英文键盘，点键盘上的麦克风），不需要的话可以在设置里关掉 Show the microphone button。

**存词**：显示文字后，长按一个英文单词，弹出小气泡；左右箭头可以把选区扩成词组，Save 存进笔记本。释义在后台生成，只在笔记本里显示。存过的词以后又出现在角色台词里时，会自动记一次"又遇到"，并把新句子加进例句（聊天里不做任何标记）。

**语法错误**：你发出的每一句英语（语音或打字）会在后台交给分析模型检查，错误记进笔记本的 Mistakes。语音输入时，和上下文对不上的词会被标成"可能发音不准"，这是模型推测，不一定准。错误每攒够 20 条（可调）自动写一份 Report，归纳常犯错误、语法点和要注意的地方；也可以随时手动生成。

**笔记本**：输入框左边魔杖菜单 → **English Notebook**，或在输入框发送 `/notebook`。

- **Words**：生词列表，可搜索、重新解释、删除、播放；**Export CSV** 导出表格（Excel 能打开，也能导入 Anki），**Copy CSV** 复制到剪贴板。
- **Mistakes**：错误记录。
- **Reports**：阶段总结。
- **Review**：
  - **Cards**：看英文和原句，先自己想，再看答案，选 Know / Don't know，没记住的过几天再出（1、2、4、7、15、30、60 天）。
  - **Listen**：只播放这个词和原句的语音，想出意思再看答案。
  - **Quiz**：英选中、中选英，全部答对才过；答错的词换成另一种题型排到最后重考。

## 数据存在哪

生词、错误、报告存在 SillyTavern 的设置里（`settings.json` 的 `extension_settings.englishCoach`）。Fish Audio 的 Key 也以明文存在这里，只适合自己用。音频缓存存在浏览器的 IndexedDB，最多 300 段，可在设置里清空。

## 已知限制

- 在 iPhone 的 TauriTavern 里：插件内录音大概率不可用（见上）；长按存词和自动播放没有在真机上测过，只在电脑浏览器里测过。
- "可能发音不准"只是根据识别结果和上下文推测，不是音素级的发音评分。

## 开发测试

`dev/mock-server.mjs` 是一个本地模拟服务（假的 Fish Audio TTS/ASR 和 OpenAI 兼容的大模型接口），不需要真 Key 就能把整条流程跑通：

```
node dev/mock-server.mjs
```

然后在测试用的 SillyTavern 里把聊天补全来源设成 Custom，地址填 `http://127.0.0.1:5055/v1`，并在浏览器控制台执行 `SillyTavern.getContext().extensionSettings.englishCoach.apiBase = 'http://127.0.0.1:5055'`，让 Fish Audio 请求也走模拟服务。用真 Key 之前，记得把 `apiBase` 改回 `https://api.fish.audio`。
