# 旧 WebView 轮询的处理方案

状态：**仅给方案，0.1.70 没有改动 Entry.java。** 本轮不处理日志游标/复制日志问题。

## 当前问题

`startHashPoller()` 为新 WebView 建立 Runnable，结束后无条件 `postDelayed(this,1500)`。旧 WebView 被闭包引用；离开农场、创建其他 WebView 后，旧任务也不停。

## 建议采用：一个有效轮询 + 弱引用 + 代号校验

1. 模块持有一个 `activePoller` 和递增的 `pollerGeneration`，不为所有 WebView 保持无限常驻任务。
2. `startHashPoller(view)` 在主线程执行：
   - 同一有效 view 已有任务则直接复用。
   - 启动另一个 view 前先 `removeCallbacks(activePoller)`，移除旧 attach listener，递增 generation。
   - Runnable 用 `WeakReference<View>`，避免 Handler 队列永久持有旧 WebView。
3. 每次 tick 先检查：
   - generation 已过期、弱引用已清空、`getWindowToken()==null`，立即停止，不再 post。
   - `getUrl()` 已离开匹配的农场路径，立即停止。
   - 暂时后台/不可见但仍是同一个农场 view，只保留单个轻量可见性检查，跳过 JS eval；回来后继续。
4. `View.OnAttachStateChangeListener.onViewDetachedFromWindow` 立即调用停止方法，取消 Handler 回调并移除 listener。
5. `onPageStarted/onPageFinished`：
   - 匹配农场页时启动/复用轮询。
   - 当前活动 view 导航至其他页面时停止。
   - 返回农场页时重新建立一个轮询；网页同 view 的 reload 不能额外叠加任务。
6. `pollLog` 的 eval 回调也携带 generation。旧回调晚到时只丢弃，不更新当前 view 的防熄屏状态。
7. 停止时清掉模块的 active view / Runnable 引用；仅撤销模块自己设置过的 `keepScreenOn`，不更改系统息屏配置。

## 生命周期顺序

```text
进入农场 -> generation++ -> 1 个 activePoller
同一 view 刷新 -> 复用 / 替换这个任务，不叠加
切到另一个农场 view -> 取消旧任务 -> generation++ -> 新任务
离开农场 / detach / view 被回收 -> cancel -> 0 个任务
旧 eval 晚回包 -> generation 不匹配 -> 丢弃
```

## 实施验收

- 同一 WebView 连续刷新，有效轮询始终不超过一个。
- 连续进出农场 20 次，不累积 Runnable 或 attach listener。
- 离开农场/销毁旧 view 后，它不再执行 `evaluateJavascript`。
- A view 的晚到回包不能改变 B view 的防熄屏状态。
- 回到农场后恢复状态轮询，现有防熄屏开关仍可用。
- 此项只改生命周期；日志序号与复制日志按用户要求留待以后，不在本次顺手重写。
