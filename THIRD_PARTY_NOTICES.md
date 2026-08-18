# 第三方来源与许可证说明

本项目是一个独立的社区实现，用于提取并重新包装公开 DeepSeek Harness 社区实验中一个范围很窄的行为干预机制。

本项目不是 DeepSeek 官方项目。

## `dsh-router-standard`

来源：

```text
https://github.com/yjh051108/dsh-router-standard
```

许可证：MIT

版权所有：

```text
Copyright (c) 2026 yjh051108
```

本项目的以下设计来源于该仓库公开的实验与实现历史：

- 首请求 RL-shaped anchor；
- 首次工具调用后 promotion；
- 对 bootstrap / promoted surface 的区分。

### PR #29

来源：

```text
https://github.com/yjh051108/dsh-router-standard/pull/29
```

PR 作者：`xxie-xd`

本项目 bootstrap 阶段暂时过滤以下自动注入消息的设计来源于 PR #29：

```text
agent-instructions
skill-catalog
```

相关消息在 promotion 后重新进入模型可见窗口。

`Starfie1d1272` 后续在该 PR 下提供了真实 session 观察，指出：

- promotion 后 Skill Catalog / loader 可以正常恢复；
- 但 capability visibility 恢复本身不一定稳定触发模型重新进行 Skill matching。

本项目的一次性 promotion transition reminder 来源于这一后续观察。该 reminder 本身目前仍视为实验性机制。

## DeepSeek Harness

来源：

```text
https://github.com/deepseek-ai/deepseek-harness
```

许可证：MIT

本项目使用的最小 persona：

```text
You are a helpful software engineer assistant.
```

以及：

```text
bash + str_replace_editor
```

这一 RL-shaped surface 参考 DeepSeek Harness 官方 `minimal` preset。

本项目运行时直接引用 DSH 安装中自带的：

```text
@deepseek-ai/dsh-tool-str-replace-editor
```

不会复制或重新分发该 package 的源码。

## `dsh-anchored-standard`

来源：

```text
https://github.com/xiaobright/dsh-anchored-standard
```

许可证：MIT

该项目被上游 routing 工作引用为 bootstrap context suppression 机制的较早来源之一。

## Attribution policy

本项目自己的代码以 MIT 许可证发布。

对于从第三方项目中直接复制或实质性改编的代码，应继续保留相应 MIT 版权与许可证要求。

---

## English summary

This project is an independent community reimplementation of a narrow behavior intervention explored in public DeepSeek Harness community work.

Primary references:

- `yjh051108/dsh-router-standard` — MIT, Copyright (c) 2026 yjh051108
- `yjh051108/dsh-router-standard` PR #29 by `xxie-xd`
- `xiaobright/dsh-anchored-standard` — MIT
- `deepseek-ai/deepseek-harness` — MIT

The one-shot post-promotion capability re-routing cue is based on a later real-session observation contributed by `Starfie1d1272`; it remains experimental.
