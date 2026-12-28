# 信息流推荐系统设计

> 日期：2026-12-27
> 范围：第一版规则化推荐（可解释、可调整、无需机器学习基础设施）；长期指标与演进方向。
> 相关：评分拆分为 `quality_score`（质量）、`popularity_score`（热度）、`interest_score`（用户兴趣）与 `final_rank`（推荐排序），定义见 [CONTENT_ENGINE.md](./CONTENT_ENGINE.md) 第 3 节。

---

## 1. 设计原则

1. **先可解释规则，后模型**：第一版用加权规则 + 启发式去重/多样性；数据积累后再考虑学习排序（Gorse/Metarank 或自建），事件字段已预留。
2. **兴趣不是唯一**：用户明确选了兴趣，也要保留高质量与探索内容，避免信息茧房；用户没兴趣时也能靠质量/热度提供价值。
3. **质量与热度解耦**：热门不等于优质；新项目不因 Star 少被直接淘汰；稳定老项目不因未更新被惩罚。
4. **重复控制是硬要求**：曝光/已读/同一作者/同一分类都要控制，避免热门项目霸屏。
5. **隐私最小化**：只记录行为相关数据，用户可关闭个性化、查看/删除兴趣、删除全部数据。
6. **Free-tier 可行**：单次信息流请求的 D1 行读与 CPU 控制在预算内（候选 ≤150~200 行，纯算术打分）。

---

## 2. 分数构成

### 2.1 用户兴趣分 `interest_score`

- **主题空间**：`topic_key` = 分类 slug（如 `category:ai`）、GitHub Topic（如 `llm`）、语言（如 `lang:python`）。不是所有 Topic 都建画像，只保留能区分内容的主题（见 2.2）。
- **存储**：`user_interests(user_id, topic_key, score, explicit, evidence_json, ai_adjust, removed, updated_at)`。
- **计算方法**（参考 xiaogit 证据模型并改进）：

```text
每个主题的原始分 S：
  + 显式兴趣（新手引导选择 / 主动收藏标签）      +9（explicit=true）
  + 收藏（bookmark）                              +6
  + 点赞（like）                                  +4
  + 分享 / 点击 GitHub                             +3
  + 有效阅读：min(3, dwell_seconds / 15) * decay
  + 多次深入浏览（≥2 个同主题项目）               +2 * decay
  - 不感兴趣（hide）                              -8
  - 取消收藏/取消点赞                            -3
  - 手动移除的主题                                removed=1（不参与计算，可恢复）

时间衰减：decay = 2 ^ (-age_days / 7)    // 7 天半衰期；只计入最近 60 天的事件（当前统计在事件发生/更新时加权）
```

- 规范化：`interest_strength = tanh(S / 6)`，范围约 [-1, 1]；仅保留 `score > 0.05` 或显式主题。
- **项目与主题的匹配**：项目 `facets = [category:<cat>, language:<lang>, ...topics]`（每项目最多取 1 个分类 + 1 个语言 + 最多 6 个 Topics，避免长尾标签稀释）；
  ```text
  interest_score = Σ_t  base_weight(t) * interest_strength(t)   （clamp 到 0..1 后使用）
  base_weight：分类 0.45，Topics 合计最多 0.40（均分），语言 0.15
  ```
  若用户显式选择了某分类/主题，匹配到的项目获得额外权重（例如 ×1.2）。
- **更新时机**：行为事件上报时增量更新相关主题（仅更新项目所属的 3~8 个主题），避免全量重算；低活跃用户批量更新；长期不活跃的主题随时间衰减（每日维护任务重算 `score` = 旧分 × 衰减因子）。
- **冷启动**：新用户 `user_interests` 由新手引导选择的分类/Topics 初始化为 `explicit=true, score=9`；跳过引导则无兴趣画像，走通用/热门/探索流。
- **手动控制**：`DELETE /v1/me/interests/{topic_key}` 设置 `removed=1`，不再参与兴趣匹配（项目仍可通过质量/探索出现）；可恢复。

### 2.2 候选主题白名单

- 只用 `topics` 表中 `enabled=1` 且 `kind IN (category, language)` 或高覆盖 Topic（出现于 ≥N 个项目、非泛化标签如 `open-source`、`github`、`app`、`android`、`web` 等纯平台词，防止所有项目同分）。
- GitHub Topic 小而散：归并别名（`llm` 与 `large-language-models` 等）；前端展示原始 Topics，推荐只用受控主题集（可在 `topics` 表标记 `recommend_enabled`）。

### 2.3 新鲜度与生命周期

```text
freshness_bonus：
  内容首次发布 0~14 天：exp(-age_days / 14) * 1.0（新内容扶持）
  新兴项目（lifecycle=emerging）：额外 +0.3
  稳定/常青项目（stable）：基础新鲜度 0.3（不为 0，持续有曝光机会）
  归档（archived）：0（除非用户关注）
```

- 热门项目防霸屏：单项目在用户侧 7 天内最多展示 2 次（除非用户主动搜索/收藏/关注）；全站热门项目通过多样性约束限制单页数量。
- 不按“最近更新时间”直接排序，避免稳定项目被埋没。

---

## 3. 推荐流程（服务端，单次请求）

```mermaid
flowchart TD
    R["GET /v1/feed?channel=&category=&cursor="] --> A["加载用户<br/>user_interests / preferences / 最近曝光"]
    A --> B["多路召回<br/>（合计 ≤200 条候选，读 feed_pool）"]
    B --> B1["① 兴趣召回：Top 兴趣分类/Topics 的优质项目"]
    B --> B2["② 热门召回：popularity_score 高"]
    B --> B3["③ 新鲜召回：近 14 天发布 / emerging"]
    B --> B4["④ 探索召回：未覆盖分类/低曝光项目随机"]
    B --> B5["⑤ 已关注项目新内容（可选，小权重）"]
    B1 & B2 & B3 & B4 & B5 --> C["合并去重（repo_id）+ 过滤<br/>已下架 / 已不感兴趣 / 最近已曝光 / 当前会话已见"]
    C --> D["计算 final_score<br/>interest + quality + popularity + freshness + exploration - penalties"]
    D --> E["多样性重排<br/>每页同分类 ≤2~3、同作者 ≤1、同语言适度分散"]
    E --> F["取 limit 条 + 生成 rank_reason + 游标"]
    F --> G["返回卡片；客户端渲染后上报曝光"]
```

### 3.1 多路召回（避免单一分数主导）

| 召回通道 | 候选比例（建议） | 查询（基于 `feed_pool`） |
| --- | --- | --- |
| 兴趣召回 | ~40% | 按用户 Top 3~5 兴趣主题对应的 category/topic 取 `quality_score DESC LIMIT 60`（按分类/主题分别查询或使用 `IN`） |
| 热门召回 | ~20% | `ORDER BY popularity_score DESC LIMIT 40`（排除已展示） |
| 新鲜/新兴召回 | ~20% | `WHERE published_at >= now-14d` 或 `lifecycle='emerging'`，按 `quality_score DESC LIMIT 40` |
| 探索召回 | ~15% | 用户历史中曝光/互动最少的分类，随机抽取质量达标项目 `LIMIT 30` |
| 关注召回 | ~5% | 已关注项目的新内容/更新（动态页为主，首页少量） |

- 候选总数控制在 **≤200 行**（免费 D1 行读约束，见 [BACKEND_ARCHITECTURE.md](./BACKEND_ARCHITECTURE.md) 4.2）；`feed_pool` 每项目一行、字段精简，保证扫描行数低。
- 去重：同一 `repo_id` 只保留一次（按最高分）；命中 `user_follows`/已收藏/已点赞的项目不需要全部重推（可降低新鲜分，或只在“关注”标识下出现）。
- 过滤：`hide`（不感兴趣）项目 90 天内不推荐（或永久，用户可在设置恢复）；最近 7 天已曝光项目降权/过滤；当前会话已展示项目直接跳过（客户端也会兜底）。

### 3.2 排序公式（可解释规则）

```text
final_score =
    w_interest  * interest_score          // 0..1
  + w_quality   * (quality_score / 100)   // 0..1
  + w_popularity* (popularity_score / 100)// 0..1（对数压缩后的热度）
  + w_fresh     * freshness_bonus         // 0..1
  + w_explore   * exploration_bonus       // 0..1（探索通道/新分类）
  + w_follow    * followed_bonus          // 1 或 0
  - p_seen      * seen_penalty            // 最近曝光/打开
  - p_category  * category_overexposure   // 当前页已出现同分类
  - p_owner     * owner_overexposure
  - p_hide      * hide_penalty            // 不感兴趣（通常直接过滤）
```

**初始默认权重（实验参数，待线上校准）**：

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `w_interest` | 0.40 | 用户兴趣权重（用户可在设置中调高/调低） |
| `w_quality` | 0.30 | 质量底座，保证任何用户都能看到优质内容 |
| `w_popularity` | 0.12 | 热度仅辅助，避免 Star 主导 |
| `w_fresh` | 0.10 | 新鲜度 |
| `w_explore` | 0.08 | 探索奖励（新分类/新兴项目） |
| `w_follow` | 0.15 | 已关注项目（覆盖在总权重之上，或直接加 0.15） |
| `p_seen` | 0.35 | 7 天内已曝光降权（每多一次再叠加，最多 0.7） |
| `p_open` | 0.25 | 14 天内打开但未收藏/点赞降权 |
| `p_category` | 0.05/同分类每多一条 | 页内多样性 |
| `p_owner` | 0.20 | 同作者第二条起重罚 |

- 用户设置中的“兴趣匹配 / 热门程度 / 探索新领域”滑块映射为 `w_interest / w_popularity / w_explore` 的相对变化并归一化（例如 interest 调高时 quality 仍保留底座 0.2）。
- 冷启动默认权重（无兴趣画像）：`interest=0`、`quality=0.45`、`popularity=0.25`、`fresh=0.15`、`explore=0.15`，并强制每页至少 20% 来自不同分类。
- **输出 `rank_reason`**（如 `quality_high`、`interest:llm`、`fresh`、`explore:music`、`followed`），用于客户端调试/设置页解释与离线评估。

### 3.3 多样性与重复控制（重排）

1. **页内分类约束**：每页 20 条中，同一分类最多 3 条（冷启动最多 2 条）；若候选不足则放宽并记录。
2. **同作者约束**：每页同一 owner 最多 1 条；连续两页避免同 owner 置顶。
3. **语言/形态分散**（可选）：同一语言连续不超过 3 条，避免整页 Python/JS 同类。
4. **热门冷却**：高 `popularity_score` 项目在单个用户 7 天内最多曝光 2 次；全站维度通过候选池限制热门项目占每页不超过 40%。
5. **新兴保护**：每页至少 2~4 条来自 `emerging` 或发布 ≤14 天内容（有库存时）。
6. **探索配额**：每页至少 1~2 条来自用户未互动过的分类（探索通道）。
7. **已看处理**：曝光（impressions）7 天窗口降权；打开（open）14 天降权；不感兴趣（hide）90 天过滤；收藏/点赞后避免反复置顶推送（可继续出现在收藏/搜索），但仍可在探索中低频出现。
8. **游标一致性**：游标携带本次排序的 `ranking_version` + 已服务列表摘要/偏移；翻页时服务端重新计算需排除已服务集合（或客户端 session_seen 传入）避免重复；同一会话内客户端再按 `repo_id` 去重。

---

## 4. 冷启动与用户生命周期

| 阶段 | 策略 |
| --- | --- |
| 首次启动（未选兴趣） | 先展示隐私/个性化说明 → 兴趣选择页（分类多选，可选 Topics，至少 1 个，可跳过）；跳过则用通用精选流（质量+热度+多样性） |
| 已选兴趣（冷启动） | `user_interests` 初始化为显式主题；首页 = 50% 兴趣相关（质量优先）+ 30% 高质量热门 + 20% 探索/新兴；权重按用户选择逐步过渡 |
| 早期（<10 次互动） | 高探索比例（25~30%），多分类展示，快速收集反馈；兴趣权重上限 0.35 |
| 成长期（10~100 次互动） | 逐步提高兴趣权重至默认 0.40；对 hide 类别迅速降权 |
| 稳定期 | 默认权重；每 30 天重置部分探索比例防固化；提供“重置兴趣”入口 |
| 不活跃回归 | 曝光历史过期自然衰减；保留显式兴趣；降低旧曝光惩罚 |

- 浏览历史页与兴趣页：展示“为什么推荐这些”（来源证据如“收藏了 2 个 AI 项目”），允许逐项删除兴趣/一键关闭个性化（关闭后回到通用流，不删除数据除非用户清除）。

---

## 5. 反馈学习与参数调整

第一版不使用在线机器学习，但规则参数必须可调、可评估：

1. **离线评估**：记录每次曝光/点击/停留/收藏/隐藏；用日志回放比较新旧权重（离线指标：CTR、有效阅读率、收藏率、隐藏率、分类多样性、重复率、新兴内容占比）。
2. **人工抽检**：每页抽样检查“推荐理由”与内容质量；对低质/误推项目及时下架或调阈值。
3. **小步调参**：每次只改 1~2 个参数，保存配置版本（`ranking_configs`，可复用 `scoring_configs` 机制），观察 7 天指标，保留回滚。
4. **分群评估**：新用户/老用户、不同兴趣用户分别看指标；避免为了整体 CTR 牺牲多样性/新兴曝光。
5. **反作弊/噪声**：不计入兴趣的异常行为（如 1 秒内大量打开、无停留批量事件）由服务端做频率/时长过滤。

**监控指标建议**：

| 指标 | 定义 | 说明 |
| --- | --- | --- |
| CTR（详情打开率） | open / impressions | 注意不要把“曝光”记成打开 |
| 有效阅读率 | read(≥10s) / open | 核心内容价值指标 |
| 收藏率/点赞率 | bookmark/like per open | 强正反馈 |
| 隐藏率 | hide / impressions | 越低越好 |
| 分类多样性 | 单页分类熵 / 覆盖分类数 | 防止同质化 |
| 重复曝光率 | 7 天内重复展示 / 总曝光 | 控制目标低 |
| 新兴内容占比 | emerging 曝光 / 总曝光 | 建议 15~25% |
| 库存覆盖 | 被展示过的已发布项目 / 总已发布 | 避免长尾永不曝光 |
| 冷启动表现 | 新用户首日互动率 | 评估引导与默认流 |

---

## 6. 伪代码（服务端实现参考）

```ts
// 输入：user, preferences, fetchPoolCandidates(queries), recentImpressions, sessionSeen
function buildFeed(user, prefs, cursor, limit = 20) {
  const interests = loadInterests(user.id);           // Map<topicKey, strength>
  const seen = recentImpressions(user.id, 7);         // Map<repoId, count>
  const opened = recentOpened(user.id, 14);           // Set<repoId>
  const hidden = loadHidden(user.id, 90);             // Set<repoId>
  const followed = loadFollows(user.id);              // Set<repoId>

  // 1. 多路召回（D1 查询，每条 LIMIT 控制总量 ≤200）
  const pools = [
    recallByInterests(interests, 60),
    recallPopular(40),
    recallFreshEmerging(40),
    recallExplore(interests, 30),
    recallFollowed(followed, 10),
  ];
  const candidates = dedupeByRepoId(pools.flat())
    .filter(c => !hidden.has(c.repoId) && !seen.has(c.repoId) && !sessionSeen.has(c.repoId));

  // 2. 打分
  const weights = prefs.personalized ? mixWeights(prefs.weights) : COLD_START_WEIGHTS;
  const scored = candidates.map(c => {
    const interest = matchInterest(c, interests);
    const fresh = freshness(c, now);
    const explore = c.fromExplore ? 1 : 0;
    let score = weights.interest * interest
      + weights.quality * (c.quality / 100)
      + weights.popularity * (c.popularity / 100)
      + weights.fresh * fresh
      + weights.explore * explore
      + (followed.has(c.repoId) ? 0.15 : 0)
      - (seen.get(c.repoId) ?? 0) * 0.35
      - (opened.has(c.repoId) ? 0.25 : 0);
    return { ...c, interest, score, reason: explain(c, interest, fresh, explore) };
  }).sort(byScoreDesc);

  // 3. 多样性重排（简单贪心）
  const result = [], categoryCount = new Map(), ownerCount = new Map();
  for (const c of scored) {
    if (result.length >= limit) break;
    const cat = categoryCount.get(c.category) ?? 0;
    const owner = ownerCount.get(c.owner) ?? 0;
    const limitCat = prefs.personalized ? 3 : 2;
    if (cat >= limitCat || owner >= 1) continue;
    // 自适应扣分/跳过：若后续无候选则放宽（第二阶段扫描）
    result.push(c);
    categoryCount.set(c.category, cat + 1);
    ownerCount.set(c.owner, owner + 1);
  }
  // 4. 保底配额：探索/新兴不足时用剩余最高分补齐（放宽多样性约束）
  return paginate(result, limit, cursor);
}
```

- 性能注意：循环内不做 JSON 深拷贝/正则；`feed_pool.topics_json` 在读取后解析一次；预计算 `category/language/owner` 列避免二次查询；整个排序 200 项在 JS 中通常 <1~2ms（实际 CPU 需 Phase 0 实测 V-01）。

---

## 7. 与其他模块的边界

- **内容引擎**负责 `quality_score`/`popularity_score` 与 `feed_pool` 更新（每日维护 + 发布时即时 upsert）。
- **API 层**负责认证、游标签名、限流、曝光聚合写入；推荐逻辑在 `engine-core/ranking` 纯函数包，便于单测与离线回放。
- **Android 端**只做展示、曝光上报（可见 ≥50% 持续 1 秒）、交互事件队列、以及本地会话去重兜底；不在客户端做重排序。
- **未来演进**：当交互数据量达到数十万级，可将 `user_interactions` 导出到离线训练/评估；如需在线学习，可评估 Gorse（Apache-2.0）或 Metarank（Apache-2.0），事件模型已对齐（impression/click/bookmark/hide/dwell）；第一版不做向量召回（Workers AI/Vectors 有免费额度但数据量与收益不足）。
