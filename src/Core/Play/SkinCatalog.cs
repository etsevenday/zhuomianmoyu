using System;
using System.Collections.Generic;
using System.Linq;

namespace Moyu.Core.Play
{
    /// <summary>三个部位（Q34）：帽、衣、竿各装 1 件，互不影响。旧版的人物、手套、场景三类已清退（WE-09）。</summary>
    public enum SkinCategory
    {
        Hat,
        Cloth,
        Rod,
    }

    /// <summary>品阶（Q34）。普通抽每件的权重就是品阶百分数：白 44、绿 30、蓝 20、紫 5、金 1。</summary>
    public enum SkinTier
    {
        White,
        Green,
        Blue,
        Purple,
        Gold,
    }

    public sealed class SkinDef
    {
        /// <summary>物品 ID：部位前缀加主题 ID，如 HAT_gold-crane；基础三件是 BASE_HAT、BASE_CLOTH、BASE_ROD。</summary>
        public string Id { get; }
        public SkinCategory Category { get; }
        /// <summary>主题 ID（如 gold-crane），三件同主题共用；美术按它和部位找图、找特效。基础件为 null。</summary>
        public string? ThemeId { get; }
        /// <summary>品阶；基础件为 null。</summary>
        public SkinTier? Tier { get; }
        /// <summary>普通抽的整数权重（品阶百分数）；基础件 0，不进池。</summary>
        public int Weight { get; }
        /// <summary>默认的基础帽、衣、竿：一开始就能穿，不进抽奖池，不算"持有"的件数。</summary>
        public bool IsBase { get; }

        public SkinDef(string id, SkinCategory category, string? themeId, SkinTier? tier, int weight, bool isBase)
        {
            Id = id;
            Category = category;
            ThemeId = themeId;
            Tier = tier;
            Weight = weight;
            IsBase = isBase;
        }
    }

    /// <summary>
    /// 六角色和 90 件抽奖池（网页核心循环 09 Q34，参数见 assets/网页核心循环参数 v0.1.json 的 gacha、skins）。
    /// 角色免费自选；帽、衣、竿 90 件只能抽到，一件六只角色通用。名称和描述在网页文字里（Q34-文案），这里只有游戏 ID 和规则。
    /// 纯外观，不影响任何玩法数值。
    /// </summary>
    public sealed class SkinCatalog
    {
        public const int DrawCost = 100;
        public const int DuplicateRefund = 20;
        /// <summary>连续重复到这个次数后，下一抽只从未拥有里等概率抽（WE-08）。</summary>
        public const int StreakForGuarantee = 4;
        /// <summary>新档、旧档迁移、坏档回落时的角色（skins.fallback_role）。</summary>
        public const string DefaultRole = "F01";

        private readonly List<SkinDef> _all;
        private readonly List<SkinDef> _pool;
        private readonly Dictionary<string, SkinDef> _byId;

        public SkinCatalog(IEnumerable<SkinDef> all)
        {
            _all = all.ToList();
            _pool = _all.Where(s => !s.IsBase).ToList();
            _byId = _all.ToDictionary(s => s.Id);
            TotalWeight = _pool.Sum(s => s.Weight);
        }

        /// <summary>六只角色：墨豆、糯耳、圆尾、团爪、栗团、薯伯（skins.free_roles）。</summary>
        public static IReadOnlyList<string> Roles => new[] { "F01", "F02", "F03", "F04", "F05", "F06" };

        public static bool IsRole(string? id) => Roles.Contains(id);

        /// <summary>认识的角色原样，不认识的（坏档、联机收到没见过的）回到 F01。</summary>
        public static string RoleOrDefault(string? id) => IsRole(id) ? id! : DefaultRole;

        /// <summary>品阶的普通抽权重（gacha.ordinary_tier_percent）。</summary>
        public static int TierWeight(SkinTier tier) => tier switch
        {
            SkinTier.White => 44,
            SkinTier.Green => 30,
            SkinTier.Blue => 20,
            SkinTier.Purple => 5,
            _ => 1,
        };

        /// <summary>部位在物品 ID 和参数 JSON 里的写法。</summary>
        public static string Prefix(SkinCategory c) => c switch
        {
            SkinCategory.Hat => "HAT",
            SkinCategory.Cloth => "CLOTH",
            _ => "ROD",
        };

        public IReadOnlyList<SkinDef> All => _all;
        /// <summary>抽奖池，按参数 JSON 的顺序（白到金，每个主题帽、衣、竿）。</summary>
        public IReadOnlyList<SkinDef> Pool => _pool;
        public IReadOnlyList<SkinDef> Bases => _all.Where(s => s.IsBase).ToList();
        /// <summary>普通抽的权重和：1800。</summary>
        public int TotalWeight { get; }

        public SkinDef? Find(string? id) => id != null && _byId.TryGetValue(id, out var s) ? s : null;
        // Stryker disable once Linq : 每个部位都有基础件（B14-50 逐项核过），First 和 FirstOrDefault 结果一样
        public SkinDef BaseOf(SkinCategory c) => _all.First(s => s.IsBase && s.Category == c);

        /// <summary>某个部位能显示的 ID：认识且部位对就原样，否则是这个部位的基础件（联机收到没见过的 ID，B14-78）。</summary>
        public string OrBase(SkinCategory c, string? id)
        {
            var s = Find(id);
            return s != null && s.Category == c ? s.Id : BaseOf(c).Id;
        }

        /// <summary>
        /// 普通抽：roll 是 [0, 1800) 里的整数，按池子顺序累加权重落到哪一件就是哪一件（不用百分比小数，WE-06）。
        /// 比如 0—43 是第 1 件，44 是第 2 件，1799 是最后一件金。
        /// </summary>
        public SkinDef PickOrdinary(int roll)
        {
            if (roll < 0 || roll >= TotalWeight) throw new ArgumentOutOfRangeException(nameof(roll));
            foreach (var s in _pool)
            {
                if (roll < s.Weight) return s;
                roll -= s.Weight;
            }
            // Stryker disable once all : 上面已核过 roll 在 [0, 权重和) 里，循环一定在池子里返回，这一行走不到
            throw new InvalidOperationException("走不到");
        }

        /// <summary>
        /// 90 件抽奖池加基础三件（Q34，参数 JSON 的 skins.unlockables、skins.default_owned）。
        /// 30 个主题按品阶排，每个主题依次是帽、衣、竿；主题 ID 是"品阶-名字"。
        /// 每次现造，不缓存：变异测试按用例切换变异，静态缓存只会在第一次用时建一次。
        /// </summary>
        public static SkinCatalog CreateWardrobe()
        {
            var list = new List<SkinDef>
            {
                new SkinDef("BASE_HAT", SkinCategory.Hat, null, null, 0, true),
                new SkinDef("BASE_CLOTH", SkinCategory.Cloth, null, null, 0, true),
                new SkinDef("BASE_ROD", SkinCategory.Rod, null, null, 0, true),
            };
            var themes = new (SkinTier Tier, string[] Names)[]
            {
                (SkinTier.White, new[] { "dawn", "knit", "ferry", "market", "birch", "linen" }),
                (SkinTier.Green, new[] { "frog", "orange", "ginkgo", "courier", "tea", "heron" }),
                (SkinTier.Blue, new[] { "porcelain", "frostwood", "swallow", "chart", "festival", "glaze" }),
                (SkinTier.Purple, new[] { "kite", "moth", "ink", "quartz", "firefly", "aurora" }),
                (SkinTier.Gold, new[] { "sun", "crane", "whale", "hour", "wish", "koi" }),
            };
            foreach (var (tier, names) in themes)
                foreach (var name in names)
                {
                    var theme = tier.ToString().ToLowerInvariant() + "-" + name;
                    foreach (var c in new[] { SkinCategory.Hat, SkinCategory.Cloth, SkinCategory.Rod })
                        list.Add(new SkinDef(Prefix(c) + "_" + theme, c, theme, tier, TierWeight(tier), false));
                }
            return new SkinCatalog(list);
        }
    }
}
