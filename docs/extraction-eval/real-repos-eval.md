# 真实 GitHub 仓库提取效果对比（20+ 仓库）

生成时间：2026-12-29T15:46:42.156Z

数据来源：修改前取自生产 API `https://gitnote.pwapi.cn/v1/repos/{owner}/{repo}` 当前已发布内容；修改后为 `backend/packages/engine-core/src/project-extract.ts` 规则引擎对同一仓库当前 GitHub 元数据与 README（优先原生中文）的实际输出。

| # | 仓库 | 原模型 | 原简介混入元数据 | 新简介来源 | 新亮点数 | 新功能数 | 亮点/功能重复 | 新简介（截断 80 字） |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | localsend/localsend | template-v1 | 是 | readme_intro（原生中文） | 0 | 0 | 0 | LocalSend 是一个跨平台应用程序，使用 REST API 和 HTTPS 加密实现设备之间的安全通信。与依赖外部服务器的其他消息应用程序不同，Local |
| 2 | langgenius/dify | template-v1 | 是 | readme_preamble（原生中文） | 2 | 4 | 0 | Dify 是开源的 AI 应用开发平台。用画布连接模型、工具和数据，发布 Web 应用或 API。 |
| 3 | krahets/hello-algo | template-v1 | 是 | readme_intro（原生中文） | 0 | 0 | 0 | 本项目旨在打造一本开源免费、新手友好的数据结构与算法入门教程。 |
| 4 | ruanyf/weekly | template-v1 | 是 | readme_preamble（原生中文） | 0 | 0 | 0 | 记录每周值得分享的科技内容，周五发布。 |
| 5 | supabase/supabase | template-v1 | 是 | readme_preamble（原生中文） | 0 | 0 | 0 | Supabase 是一个开源的 Firebase 替代品。我们正在使用企业级的开源工具构建 Firebase 的功能。 |
| 6 | microsoft/vscode | template-v1 | 是 | github_description | 0 | 0 | 0 | Visual Studio Code |
| 7 | torvalds/linux | template-v1 | 是 | github_description | 0 | 0 | 0 | Linux kernel source tree |
| 8 | react/react | template-v1 | 是 | github_description | 0 | 0 | 0 | The library for web and native user interfaces. |
| 9 | flutter/flutter | template-v1 | 是 | github_description | 4 | 0 | 0 | Flutter makes it easy and fast to build beautiful apps for mobile and beyond |
| 10 | ollama/ollama | template-v1 | 是 | github_description | 0 | 0 | 0 | Get up and running with Inkling, Kimi, GLM, MiniMax, DeepSeek, gpt-oss, Qwen, Ge |
| 11 | n8n-io/n8n | template-v1 | 是 | github_description | 2 | 4 | 0 | Fair-code workflow automation platform with native AI capabilities. Combine visu |
| 12 | yt-dlp/yt-dlp | template-v1 | 是 | github_description | 0 | 0 | 0 | A feature-rich command-line audio/video downloader |
| 13 | kubernetes/kubernetes | template-v1 | 是 | github_description | 0 | 0 | 0 | Production-Grade Container Scheduling and Management |
| 14 | golang/go | template-v1 | 是 | github_description | 0 | 0 | 0 | The Go programming language |
| 15 | rust-lang/rust | template-v1 | 是 | github_description | 3 | 0 | 0 | Empowering everyone to build reliable and efficient software. |
| 16 | neovim/neovim | template-v1 | 是 | github_description | 2 | 4 | 0 | Vim-fork focused on extensibility and usability |
| 17 | BurntSushi/ripgrep | template-v1 | 是 | github_description | 4 | 0 | 0 | ripgrep recursively searches directories for a regex pattern while respecting yo |
| 18 | python/cpython | template-v1 | 是 | github_description | 0 | 0 | 0 | The Python programming language |
| 19 | ohmyzsh/ohmyzsh | template-v1 | 是 | github_description | 0 | 0 | 0 | 🙃 A delightful, community-driven framework for managing your zsh configuration. |
| 20 | godotengine/godot | template-v1 | 是 | github_description | 0 | 0 | 0 | Godot Engine – Multi-platform 2D and 3D game engine |
| 21 | tldr-pages/tldr | template-v1 | 是 | github_description | 0 | 0 | 0 | Collaborative cheatsheets for console commands 📚. |
| 22 | rustdesk/rustdesk | template-v1 | 是 | readme_preamble（原生中文） | 0 | 0 | 0 | 远程桌面软件，开箱即用，无需任何配置。您完全掌控数据，不用担心安全问题。您可以使用我们的注册/中继服务器，或者自己设置，亦或者开发您的版本。 |
| 23 | puppeteer/puppeteer | template-v1 | 是 | github_description | 0 | 0 | 0 | JavaScript API for Chrome and Firefox |
| 24 | tw93/Mole | template-v1 | 是 | readme_preamble（原生中文） | 2 | 4 | 0 | Mac 深度清理、应用卸载、系统优化、磁盘分析与状态监控，免费开源命令行，另有原生 Mac App |

- 成功抓取并评估：24/24 个仓库
- 修改前简介包含元数据/Stars/Fork/License/“项目简介：”等噪音：24 个；修改后：0 个
- 修改后亮点/主要功能存在重复条目的仓库：0 个
- 修改后识别并使用原生中文 README 的仓库：7 个

## 逐仓库修改前后对比

### localsend/localsend
- 修改前模型：`template-v1`；简介：localsend 是 localsend 维护的一个Dart开源项目。项目简介：An open-source cross-platform alternative to AirDrop。采用 Apache-2.0 许可证。当前获得 106844 Star、6292 Fork，最近推送时间为 2026-12-25。以上信息来自仓库元数据，待人工或 AI 进一步补充。
- 修改前亮点：An open-source cross-platform；Dart 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：localsend
- 修改后简介：LocalSend 是一个跨平台应用程序，使用 REST API 和 HTTPS 加密实现设备之间的安全通信。与依赖外部服务器的其他消息应用程序不同，LocalSend 不需要互联网连接或第三方服务器，因此成为本地通信的快速可靠解决方案。
- 修改后核心亮点：（无，模块将隐藏）
- 修改后主要功能：（无，模块将隐藏）
- 来源：README=support/readme/README_ZH.md，prompt=readme_intro，highlights=none，features=none，原生中文优先=true
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=0，功能数=0

### langgenius/dify
- 修改前模型：`template-v1`；简介：dify 是 langgenius 维护的一个Python开源项目。项目简介：Build Agentic workflows, RAG pipelines, with rich AI model and tool support on one collaborative workspace. Deploy on cl。当前获得 163852 Star、26017 Fork，最近推送时间为 2026
- 修改前亮点：Build Agentic workflows, RAG p；Python 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：dify
- 修改后简介：Dify 是开源的 AI 应用开发平台。用画布连接模型、工具和数据，发布 Web 应用或 API。
- 修改后核心亮点：用工作流自动处理任务：根据客服工单起草回复。工作流先对客户请求进行分类，再转到相应分支生成草稿，随后暂停，等待人工审核。你可以定时运行工作流，也可以通过 Webhook 触发。 工作流指南；为智能体接入工具
- 修改后主要功能：用知识库回答问题（RAG）：搭建一个根据产品手册回答问题的客服助手。导入文件或网页，选择分段方式和索引方法，再输入问题，测试能检索到哪些段落。 知识库指南；在多轮对话中保留上下文：用 Chatflow 构建能记住上下文的对话应用。客户查询订单后，可以直接追问“什么时候能到？”，无需再次提供订单号。 Chatflow 指南；比较模型和提示词：用同一条翻译提示词测试不同模型。将原文和目标语言设为变量，比较托管模型或自部署模型给出的译文。 模型供应商；发布和监控应用：发布 Web 应用，在网站中嵌入聊天机器人，或通过 API 调用工作流。；查看运行日志、延迟和 Token 用量，找出耗时较长的步骤。使用 Opik、Langfuse 或 Arize Phoenix 追踪请求。
- 来源：README=docs/zh-CN/README.md，prompt=readme_preamble，highlights=readme_section，features=readme_section，原生中文优先=true
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=2，功能数=4

### krahets/hello-algo
- 修改前模型：`template-v1`；简介：hello-algo 是 krahets 维护的一个Python开源项目。项目简介：《Hello 算法》：动画图解、一键运行的数据结构与算法教程。支持简中、繁中、English、日本語，提供 Python, Java, C++, C, C#, JS, Go, Swift, Rust, Ruby, Kotlin, TS, D。当前获得 133648 Star、15581 Fork，最近推送时间为 2
- 修改前亮点：《Hello 算法》：动画图解、一键运行的数据结构与算法教程；Python 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：hello-algo
- 修改后简介：本项目旨在打造一本开源免费、新手友好的数据结构与算法入门教程。
- 修改后核心亮点：（无，模块将隐藏）
- 修改后主要功能：（无，模块将隐藏）
- 来源：README=README.md，prompt=readme_intro，highlights=none，features=none，原生中文优先=true
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=0，功能数=0

### ruanyf/weekly
- 修改前模型：`template-v1`；简介：weekly 是 ruanyf 维护的一个多种语言开源项目。项目简介：科技爱好者周刊，每周五发布。当前获得 111608 Star、4643 Fork，最近推送时间为 2026-12-27。以上信息来自仓库元数据，待人工或 AI 进一步补充。
- 修改前亮点：科技爱好者周刊，每周五发布；多种语言 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：weekly
- 修改后简介：记录每周值得分享的科技内容，周五发布。
- 修改后核心亮点：（无，模块将隐藏）
- 修改后主要功能：（无，模块将隐藏）
- 来源：README=README.md，prompt=readme_preamble，highlights=none，features=none，原生中文优先=true
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=0，功能数=0

### supabase/supabase
- 修改前模型：`template-v1`；简介：supabase 是 supabase 维护的一个TypeScript开源项目。项目简介：The Postgres development platform. Supabase gives you a dedicated Postgres database to build your web, mobile, and AI ap。采用 Apache-2.0 许可证。当前获得 116540 Star
- 修改前亮点：The Postgres development platf；TypeScript 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：supabase
- 修改后简介：Supabase 是一个开源的 Firebase 替代品。我们正在使用企业级的开源工具构建 Firebase 的功能。
- 修改后核心亮点：（无，模块将隐藏）
- 修改后主要功能：（无，模块将隐藏）
- 来源：README=i18n/README.zh-cn.md，prompt=readme_preamble，highlights=none，features=none，原生中文优先=true
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=0，功能数=0

### microsoft/vscode
- 修改前模型：`template-v1`；简介：vscode 是 microsoft 维护的一个TypeScript开源项目。项目简介：Visual Studio Code。采用 MIT 许可证。当前获得 194808 Star、43535 Fork，最近推送时间为 2026-12-28。以上信息来自仓库元数据，待人工或 AI 进一步补充。
- 修改前亮点：Visual Studio Code；TypeScript 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：vscode
- 修改后简介：Visual Studio Code
- 修改后核心亮点：（无，模块将隐藏）
- 修改后主要功能：（无，模块将隐藏）
- 来源：README=README.md，prompt=github_description，highlights=none，features=none，原生中文优先=false
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=0，功能数=0

### torvalds/linux
- 修改前模型：`template-v1`；简介：linux 是 torvalds 维护的一个C开源项目。项目简介：Linux kernel source tree。当前获得 258266 Star、66929 Fork，最近推送时间为 2026-12-28。以上信息来自仓库元数据，待人工或 AI 进一步补充。
- 修改前亮点：Linux kernel source tree；C 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：linux
- 修改后简介：Linux kernel source tree
- 修改后核心亮点：（无，模块将隐藏）
- 修改后主要功能：（无，模块将隐藏）
- 来源：README=README，prompt=github_description，highlights=none，features=none，原生中文优先=false
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=0，功能数=0

### react/react
- 修改前模型：`template-v1`；简介：react 是 react 维护的一个JavaScript开源项目。项目简介：The library for web and native user interfaces.。采用 MIT 许可证。当前获得 251678 Star、51931 Fork，最近推送时间为 2026-12-25。以上信息来自仓库元数据，待人工或 AI 进一步补充。
- 修改前亮点：The library for web and native；JavaScript 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：react
- 修改后简介：The library for web and native user interfaces.
- 修改后核心亮点：（无，模块将隐藏）
- 修改后主要功能：（无，模块将隐藏）
- 来源：README=README.md，prompt=github_description，highlights=none，features=none，原生中文优先=false
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=0，功能数=0

### flutter/flutter
- 修改前模型：`template-v1`；简介：flutter 是 flutter 维护的一个Dart开源项目。项目简介：Flutter makes it easy and fast to build beautiful apps for mobile and beyond。采用 BSD-3-Clause 许可证。当前获得 181901 Star、31541 Fork，最近推送时间为 2026-12-25。以上信息来自仓库元数据，待人工或 AI
- 修改前亮点：Flutter makes it easy and fast；Dart 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：flutter
- 修改后简介：Flutter makes it easy and fast to build beautiful apps for mobile and beyond
- 修改后核心亮点：Beautiful user experiences：We want to enable designers to deliver their full creative vision without being forced to water it down due to limitations of the underlying framework.…；Fast results：Flutter is fast. It's powered by hardware-accelerated 2D graphics libraries like [Skia] (which underpins Chrome and Android) and [Impeller]. We architected…；Productive development：Flutter offers stateful hot reload, allowing you to make changes to your code and see the results instantly without restarting your app or losing its state.；Extensible and open model：Flutter works with any development tool (or none at all), and also includes editor plug-ins for both [Visual Studio Code] and [IntelliJ / Android Studio].…
- 修改后主要功能：（无，模块将隐藏）
- 来源：README=README.md，prompt=github_description，highlights=readme_section，features=none，原生中文优先=false
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=4，功能数=0

### ollama/ollama
- 修改前模型：`template-v1`；简介：ollama 是 ollama 维护的一个Go开源项目。项目简介：Get up and running with Inkling, Kimi, GLM, MiniMax, DeepSeek, gpt-oss, Qwen, Gemma and other models.。采用 MIT 许可证。当前获得 191782 Star、19981 Fork，最近推送时间为 2026-12-29…
- 修改前亮点：Get up and running with…；Go 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：ollama
- 修改后简介：Get up and running with Inkling, Kimi, GLM, MiniMax, DeepSeek, gpt-oss, Qwen, Gemma and other models.
- 修改后核心亮点：（无，模块将隐藏）
- 修改后主要功能：（无，模块将隐藏）
- 来源：README=README.md，prompt=github_description，highlights=none，features=none，原生中文优先=false
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=0，功能数=0

### n8n-io/n8n
- 修改前模型：`template-v1`；简介：n8n 是 n8n-io 维护的一个TypeScript开源项目。项目简介：Fair-code workflow automation platform with native AI capabilities. Combine visual building with custom code, self-host 。当前获得 215778 Star、62018 Fork，最近推送时间为 2026-
- 修改前亮点：Fair-code workflow automation；TypeScript 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：n8n
- 修改后简介：Fair-code workflow automation platform with native AI capabilities. Combine visual building with custom code, self-host or cloud, 400+ integrations.
- 修改后核心亮点：AI-Native Automation Platform：Build and operationalize AI workflows and multi-step agents using your own data, models, and tools；Model Flexibility, No Lock-In: Connect to OpenAI, Anthropic,：Google, or open-source models and switch providers without changing your architecture
- 修改后主要功能：From Prototype to Production：Design multi-step AI workflows with logic, tool use, human approvals, and full observability；Code When You Need It：Combine visual building with JavaScript, Python, and npm packages for advanced AI workflows；Enterprise-Ready AI：Self-host or deploy securely with role-based access, audit trails, and support for sensitive data；Leverage What Already Exists：1500+ integrations and 9,000+ workflow templates to connect AI with your existing systems
- 来源：README=README.md，prompt=github_description，highlights=readme_section，features=readme_section，原生中文优先=false
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=2，功能数=4

### yt-dlp/yt-dlp
- 修改前模型：`template-v1`；简介：yt-dlp 是 yt-dlp 维护的一个Python开源项目。项目简介：A feature-rich command-line audio/video downloader。采用 Unlicense 许可证。当前获得 218967 Star、19439 Fork，最近推送时间为 2026-12-26。以上信息来自仓库元数据，待人工或 AI 进一步补充。
- 修改前亮点：A feature-rich command-line au；Python 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：yt-dlp
- 修改后简介：A feature-rich command-line audio/video downloader
- 修改后核心亮点：（无，模块将隐藏）
- 修改后主要功能：（无，模块将隐藏）
- 来源：README=README.md，prompt=github_description，highlights=none，features=none，原生中文优先=false
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=0，功能数=0

### kubernetes/kubernetes
- 修改前模型：`template-v1`；简介：kubernetes 是 kubernetes 维护的一个Go开源项目。项目简介：Production-Grade Container Scheduling and Management。采用 Apache-2.0 许可证。当前获得 127967 Star、44634 Fork，最近推送时间为 2026-12-27。以上信息来自仓库元数据，待人工或 AI 进一步补充。
- 修改前亮点：Production-Grade Container Sch；Go 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：kubernetes
- 修改后简介：Production-Grade Container Scheduling and Management
- 修改后核心亮点：（无，模块将隐藏）
- 修改后主要功能：（无，模块将隐藏）
- 来源：README=README.md，prompt=github_description，highlights=none，features=none，原生中文优先=false
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=0，功能数=0

### golang/go
- 修改前模型：`template-v1`；简介：go 是 golang 维护的一个Go开源项目。项目简介：The Go programming language。采用 BSD-3-Clause 许可证。当前获得 138687 Star、19614 Fork，最近推送时间为 2026-12-25。以上信息来自仓库元数据，待人工或 AI 进一步补充。
- 修改前亮点：The Go programming language；Go 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：go
- 修改后简介：The Go programming language
- 修改后核心亮点：（无，模块将隐藏）
- 修改后主要功能：（无，模块将隐藏）
- 来源：README=README.md，prompt=github_description，highlights=none，features=none，原生中文优先=false
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=0，功能数=0

### rust-lang/rust
- 修改前模型：`template-v1`；简介：rust 是 rust-lang 维护的一个Rust开源项目。项目简介：Empowering everyone to build reliable and efficient software.。采用 Apache-2.0 许可证。当前获得 122344 Star、16261 Fork，最近推送时间为 2026-12-28。以上信息来自仓库元数据，待人工或 AI 进一步补充。
- 修改前亮点：Empowering everyone to build r；Rust 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：rust
- 修改后简介：Empowering everyone to build reliable and efficient software.
- 修改后核心亮点：Performance：Fast and memory-efficient, suitable for critical services, embedded devices, and easily integrated with other languages.；Reliability：Our rich type system and ownership model ensure memory and thread safety, reducing bugs at compile-time.；Productivity：Comprehensive documentation, a compiler committed to providing great diagnostics, and advanced tooling including package manager and build tool ([Cargo]), auto-formatter…
- 修改后主要功能：（无，模块将隐藏）
- 来源：README=README.md，prompt=github_description，highlights=readme_section，features=none，原生中文优先=false
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=3，功能数=0

### neovim/neovim
- 修改前模型：`template-v1`；简介：neovim 是 neovim 维护的一个Vim Script开源项目。项目简介：Vim-fork focused on extensibility and usability。当前获得 104641 Star、7419 Fork，最近推送时间为 2026-12-29。以上信息来自仓库元数据，待人工或 AI 进一步补充。
- 修改前亮点：Vim-fork focused on…；Vim Script 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：neovim
- 修改后简介：Vim-fork focused on extensibility and usability
- 修改后核心亮点：Modern GUIs；API access from any language including C/C++, C#, Clojure, D,：Elixir, Go, Haskell, Java/Kotlin, JavaScript/Node.js, Julia, Lisp, Lua, Perl, Python, Racket, Ruby, Rust
- 修改后主要功能：Embedded, scriptable terminal emulator；Asynchronous job control；Shared data (shada) among multiple editor instances；XDG base directories support
- 来源：README=README.md，prompt=github_description，highlights=readme_section，features=readme_section，原生中文优先=false
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=2，功能数=4

### BurntSushi/ripgrep
- 修改前模型：`template-v1`；简介：ripgrep 是 BurntSushi 维护的一个Rust开源项目。项目简介：ripgrep recursively searches directories for a regex pattern while respecting your gitignore。采用 Unlicense 许可证。当前获得 71322 Star、3135 Fork，最近推送时间为 2026-12-23。以上信息来
- 修改前亮点：ripgrep recursively searches d；Rust 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：ripgrep
- 修改后简介：ripgrep recursively searches directories for a regex pattern while respecting your gitignore
- 修改后核心亮点：It can replace many use cases served by other search tools：because it contains most of their features and is generally faster. (See the FAQ for more details on whether ripgrep can truly replace grep.)；Like other tools specialized to code search, ripgrep defaults：to recursive search and does automatic filtering. Namely, ripgrep won't search files ignored by your .gitignore/.ignore/.rgignore files, it won't search hidden files and it won't…；ripgrep can search specific types of files.：For example, rg -tpy foo limits your search to Python files and rg -Tjs foo excludes JavaScript files from your search. ripgrep can be taught about new file types with custom…；ripgrep supports many features found in grep, such as showing：the context of search results, searching multiple patterns, highlighting matches with color and full Unicode support. Unlike GNU grep, ripgrep stays fast while supporting Unicode…
- 修改后主要功能：（无，模块将隐藏）
- 来源：README=README.md，prompt=github_description，highlights=readme_section，features=none，原生中文优先=false
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=4，功能数=0

### python/cpython
- 修改前模型：`template-v1`；简介：cpython 是 python 维护的一个Python开源项目。项目简介：The Python programming language。当前获得 76997 Star、36147 Fork，最近推送时间为 2026-12-28。以上信息来自仓库元数据，待人工或 AI 进一步补充。
- 修改前亮点：The Python programming languag；Python 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：cpython
- 修改后简介：The Python programming language
- 修改后核心亮点：（无，模块将隐藏）
- 修改后主要功能：（无，模块将隐藏）
- 来源：README=README.rst，prompt=github_description，highlights=none，features=none，原生中文优先=false
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=0，功能数=0

### ohmyzsh/ohmyzsh
- 修改前模型：`template-v1`；简介：ohmyzsh 是 ohmyzsh 维护的一个Shell开源项目。项目简介：🙃 A delightful, community-driven framework for managing your zsh configuration. Built by 2,600+ contributors, with hund。采用 MIT 许可证。当前获得 191756 Star、26467 Fork，最近
- 修改前亮点：🙃 A delightful, community-dri；Shell 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：ohmyzsh
- 修改后简介：🙃 A delightful, community-driven framework for managing your zsh configuration.
- 修改后核心亮点：（无，模块将隐藏）
- 修改后主要功能：（无，模块将隐藏）
- 来源：README=README.md，prompt=github_description，highlights=none，features=none，原生中文优先=false
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=0，功能数=0

### godotengine/godot
- 修改前模型：`template-v1`；简介：godot 是 godotengine 维护的一个C++开源项目。项目简介：Godot Engine – Multi-platform 2D and 3D game engine。采用 MIT 许可证。当前获得 123035 Star、28170 Fork，最近推送时间为 2026-12-27。以上信息来自仓库元数据，待人工或 AI 进一步补充。
- 修改前亮点：Godot Engine – Multi-platform；C++ 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：godot
- 修改后简介：Godot Engine – Multi-platform 2D and 3D game engine
- 修改后核心亮点：（无，模块将隐藏）
- 修改后主要功能：（无，模块将隐藏）
- 来源：README=README.md，prompt=github_description，highlights=none，features=none，原生中文优先=false
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=0，功能数=0

### tldr-pages/tldr
- 修改前模型：`template-v1`；简介：tldr 是 tldr-pages 维护的一个Markdown开源项目。项目简介：Collaborative cheatsheets for console commands 📚.。当前获得 64538 Star、5702 Fork，最近推送时间为 2026-12-28。以上信息来自仓库元数据，待人工或 AI 进一步补充。
- 修改前亮点：Collaborative cheatsheets for；Markdown 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：tldr
- 修改后简介：Collaborative cheatsheets for console commands 📚.
- 修改后核心亮点：（无，模块将隐藏）
- 修改后主要功能：（无，模块将隐藏）
- 来源：README=README.md，prompt=github_description，highlights=none，features=none，原生中文优先=false
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=0，功能数=0

### rustdesk/rustdesk
- 修改前模型：`template-v1`；简介：rustdesk 是 rustdesk 维护的Rust开源项目。仓库描述：An open-source remote desktop application designed for self-hosting, as an alternative to TeamViewer.项目采用 AGPL-3.0 许可证。当前获得 138353 Star、22895 Fork，最近更新于…
- 修改前亮点：无
- 修改前主要功能：无
- 修改后标题：rustdesk
- 修改后简介：远程桌面软件，开箱即用，无需任何配置。您完全掌控数据，不用担心安全问题。您可以使用我们的注册/中继服务器，或者自己设置，亦或者开发您的版本。
- 修改后核心亮点：（无，模块将隐藏）
- 修改后主要功能：（无，模块将隐藏）
- 来源：README=docs/README-ZH.md，prompt=readme_preamble，highlights=none，features=none，原生中文优先=true
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=0，功能数=0

### puppeteer/puppeteer
- 修改前模型：`template-v1`；简介：puppeteer 是 puppeteer 维护的一个TypeScript开源项目。项目简介：JavaScript API for Chrome and Firefox。采用 Apache-2.0 许可证。当前获得 96010 Star、9592 Fork，最近推送时间为 2026-12-28。以上信息来自仓库元数据，待人工或 AI 进一步补充。
- 修改前亮点：JavaScript API for Chrome and；TypeScript 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：puppeteer
- 修改后简介：JavaScript API for Chrome and Firefox
- 修改后核心亮点：（无，模块将隐藏）
- 修改后主要功能：（无，模块将隐藏）
- 来源：README=README.md，prompt=github_description，highlights=none，features=none，原生中文优先=false
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=0，功能数=0

### tw93/Mole
- 修改前模型：`template-v1`；简介：Mole 是 tw93 维护的一个Shell开源项目。项目简介：🐹 Open-source Mac and PC cleaner. Keep your machine clean, light, and running like new. Fast CLI, plus native Mac and W。采用 GPL-3.0 许可证。当前获得 79292 Star、2933 Fork，最近推送时间
- 修改前亮点：🐹 Open-source Mac and PC clea；Shell 技术栈
- 修改前主要功能：开源实现；社区认可；维护记录
- 修改后标题：Mole
- 修改后简介：Mac 深度清理、应用卸载、系统优化、磁盘分析与状态监控，免费开源命令行，另有原生 Mac App
- 修改后核心亮点：多合一命令行：把 CleanMyMac、AppCleaner、DaisyDisk 与 iStat Menus 的日常用法放进一个终端命令；深度清理：清除系统缓存、应用日志与卸载残留，释放磁盘空间
- 修改后主要功能：应用卸载：移除应用程序，同步清理配置文件与自启动项；磁盘分析：终端交互式浏览目录层级，定位占用空间的大文件；系统优化：刷新 DNS、QuickLook 与图标缓存，优化系统数据库；实时监控：在终端看板中实时查看 CPU、内存、磁盘读写、网络流量与进程
- 来源：README=README_CN.md，prompt=readme_preamble，highlights=readme_section，features=readme_section，原生中文优先=true
- 检查：简介含元数据=false，亮点/功能重复=0，亮点数=2，功能数=4
