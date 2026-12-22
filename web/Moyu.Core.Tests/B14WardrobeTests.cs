using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using Moyu.Core.Play;
using Moyu.Core.Scene;

namespace Moyu.Core.Tests;

/// <summary>
/// B14 用例表（doc/测试用例/B14 角色皮肤与特效.md）里方式为 N 的内核用例：90 件奖池和抽奖（WE-06、WE-08）、
/// 角色和装备（WE-07）、旧档迁移（WE-09）。房间同步在 B14RoomTests。
/// 抽奖要某个随机数时用 Draw 的 roll 参数直接给整数（0—1799 或 0—N-1），不找种子。
/// </summary>
public class B14WardrobeTests
{
    private const string M1 = MapCatalog.Pond;
    private const string M2 = MapCatalog.Stream;
    // 每次现造：变异测试按用例切换变异，静态缓存的目录只会在第一次用时建一次
    private static FishCatalog Fish => FishCatalog.CreateTemporary();
    private static SkinCatalog Skins => SkinCatalog.CreateWardrobe();
    private static readonly JsonSerializerOptions Json = new() { Converters = { new JsonStringEnumConverter() } };

    private static PlayEngine NewEngine(ulong seed = 1) =>
        new(PlayEngine.NewProfile("test", seed, Skins), Fish, Skins);

    /// <summary>金币 coins、已拥有池子里第 owned 这几件（下标）、连续重复 streak。</summary>
    private static PlayEngine Engine(int coins, IEnumerable<int> owned, int streak = 0, ulong seed = 1)
    {
        var e = NewEngine(seed);
        var pool = Skins.Pool;
        e.Profile.OwnedSkins.AddRange(owned.Select(i => pool[i].Id));
        e.Profile.Coins = coins;
        e.Profile.DuplicateStreak = streak;
        return e;
    }

    /// <summary>每次都给 value 的随机数，并记下被要的范围 n（普通抽 1800，必新抽是未拥有件数）。</summary>
    private sealed class Roll
    {
        private readonly int _value;
        public readonly List<int> Bounds = new();
        public Roll(int value) => _value = value;
        public int Next(int n)
        {
            Bounds.Add(n);
            return _value;
        }
    }

    private static TradeResult DrawWith(PlayEngine e, string op, int value, Roll? roll = null)
    {
        roll ??= new Roll(value);
        return e.Draw(op, 0, roll.Next);
    }

    private static ulong SeedWhere(Func<ulong, bool> ok)
    {
        for (ulong s = 1; s < 100000; s++)
            if (ok(s)) return s;
        throw new InvalidOperationException("找不到满足条件的种子");
    }

    private static JsonElement Params()
    {
        var dir = new DirectoryInfo(TestContext.CurrentContext.TestDirectory);
        while (dir != null && !Directory.Exists(Path.Combine(dir.FullName, "doc", "策划案"))) dir = dir.Parent;
        if (dir == null) throw new DirectoryNotFoundException("找不到仓库根目录");
        var path = Path.Combine(dir.FullName, "doc", "策划案", "网页核心循环 v0.1", "assets", "网页核心循环参数 v0.1.json");
        return JsonDocument.Parse(File.ReadAllText(path)).RootElement;
    }

    // ---------- 奖池和抽奖 ----------

    [Test(Description = "B14-50 WE-06：奖池和参数 JSON 逐项相等——90 个不重复 ID、帽衣竿各 30、五品阶各 18、权重 44/30/20/5/1 和 1800；基础三件不在池里；六角色、费用、返还、保底次数也对得上")]
    public void Pool_matches_parameter_json()
    {
        var json = Params();
        var gacha = json.GetProperty("gacha");
        var skins = json.GetProperty("skins");
        var cat = Skins;
        var pool = cat.Pool;
        var items = skins.GetProperty("unlockables").EnumerateArray().ToList();

        Assert.That(pool, Has.Count.EqualTo(90));
        Assert.That(items, Has.Count.EqualTo(gacha.GetProperty("unlockable_count").GetInt32()));
        Assert.That(pool.Select(s => s.Id).Distinct().Count(), Is.EqualTo(90));
        for (int i = 0; i < items.Count; i++)
        {
            var j = items[i];
            var s = pool[i];
            var where = $"第 {i + 1} 件 {j.GetProperty("id").GetString()}";
            Assert.That(s.Id, Is.EqualTo(j.GetProperty("id").GetString()), where);
            Assert.That(SkinCatalog.Prefix(s.Category), Is.EqualTo(j.GetProperty("category").GetString()), where);
            Assert.That(s.ThemeId, Is.EqualTo(j.GetProperty("theme_id").GetString()), where);
            Assert.That(s.Tier.ToString()!.ToLowerInvariant(), Is.EqualTo(j.GetProperty("tier").GetString()), where);
            Assert.That(s.Weight, Is.EqualTo(j.GetProperty("ordinary_weight").GetInt32()), where);
            Assert.That(s.IsBase, Is.False, where);
            Assert.That(cat.Find(s.Id), Is.SameAs(s), where);
        }
        foreach (SkinCategory c in Enum.GetValues(typeof(SkinCategory)))
            Assert.That(pool.Count(s => s.Category == c), Is.EqualTo(30), c.ToString());
        foreach (var tp in gacha.GetProperty("ordinary_tier_percent").EnumerateObject())
        {
            var tier = Enum.Parse<SkinTier>(tp.Name, ignoreCase: true);
            Assert.That(SkinCatalog.TierWeight(tier), Is.EqualTo(tp.Value.GetInt32()), tp.Name);
            Assert.That(pool.Count(s => s.Tier == tier), Is.EqualTo(18), tp.Name);
            Assert.That(pool.Where(s => s.Tier == tier).All(s => s.Weight == tp.Value.GetInt32()), tp.Name);
        }
        Assert.That(Enum.GetValues(typeof(SkinTier)), Has.Length.EqualTo(5));
        Assert.That(cat.TotalWeight, Is.EqualTo(1800));
        Assert.That(cat.TotalWeight, Is.EqualTo(gacha.GetProperty("ordinary_total_weight").GetInt32()));
        Assert.That(gacha.GetProperty("draw_cost").GetInt32(), Is.EqualTo(SkinCatalog.DrawCost));
        Assert.That(gacha.GetProperty("minimum_balance_before_draw").GetInt32(), Is.EqualTo(SkinCatalog.DrawCost));
        Assert.That(gacha.GetProperty("duplicate_refund").GetInt32(), Is.EqualTo(SkinCatalog.DuplicateRefund));
        Assert.That(gacha.GetProperty("pity_when_streak_before_draw_at_least").GetInt32(), Is.EqualTo(SkinCatalog.StreakForGuarantee));
        Assert.That((SkinCatalog.DrawCost, SkinCatalog.DuplicateRefund, SkinCatalog.StreakForGuarantee), Is.EqualTo((100, 20, 4)));

        // 基础三件：每个部位一件，不在池里
        var bases = skins.GetProperty("default_owned").EnumerateArray().Select(x => x.GetString()).ToList();
        Assert.That(cat.Bases.Select(b => b.Id), Is.EqualTo(bases));
        Assert.That(cat.All, Has.Count.EqualTo(93));
        foreach (SkinCategory c in Enum.GetValues(typeof(SkinCategory)))
        {
            var b = cat.BaseOf(c);
            Assert.That((b.Id, b.IsBase, b.Weight, b.Tier, b.ThemeId), Is.EqualTo(("BASE_" + SkinCatalog.Prefix(c), true, 0, (SkinTier?)null, (string?)null)));
        }
        Assert.That(pool.Select(s => s.Id), Has.No.Member("BASE_HAT").And.No.Member("BASE_CLOTH").And.No.Member("BASE_ROD"));
        Assert.That(cat.Find(null), Is.Null);
        Assert.That(cat.Find("NOPE"), Is.Null);

        // 六角色
        Assert.That(SkinCatalog.Roles, Is.EqualTo(skins.GetProperty("free_roles").EnumerateArray().Select(r => r.GetProperty("id").GetString())));
        Assert.That(skins.GetProperty("fallback_role").GetString(), Is.EqualTo(SkinCatalog.DefaultRole));
        Assert.That(gacha.GetProperty("auto_equip").GetBoolean(), Is.False);
    }

    [TestCase(0, 0)]
    [TestCase(43, 0)]
    [TestCase(44, 1)]
    [TestCase(87, 1)]
    [TestCase(88, 2)]
    [TestCase(791, 17)]
    [TestCase(792, 18)]
    [TestCase(821, 18)]
    [TestCase(822, 19)]
    [TestCase(1331, 35)]
    [TestCase(1332, 36)]
    [TestCase(1691, 53)]
    [TestCase(1692, 54)]
    [TestCase(1781, 71)]
    [TestCase(1782, 72)]
    [TestCase(1798, 88)]
    [TestCase(1799, 89)]
    [Test(Description = "B14-51 WE-06：普通抽按整数权重落点——0—43 第 1 件、44 第 2 件、每个品阶的首尾、1799 最后一件金")]
    public void Ordinary_pick_boundaries(int roll, int index)
    {
        var cat = Skins;
        Assert.That(cat.PickOrdinary(roll).Id, Is.EqualTo(cat.Pool[index].Id));
    }

    [Test(Description = "B14-51 WE-06：0—1799 全取一遍，白绿蓝紫金各 792/540/360/90/18 次，每件的次数等于它的权重；范围外的随机数报错；抽奖用的是 0—1799")]
    public void Ordinary_pick_sweep()
    {
        var cat = Skins;
        var counts = Enumerable.Range(0, 1800).Select(cat.PickOrdinary).GroupBy(s => s.Id).ToDictionary(g => g.Key, g => g.Count());
        foreach (var s in cat.Pool) Assert.That(counts[s.Id], Is.EqualTo(s.Weight), s.Id);
        var byTier = Enumerable.Range(0, 1800).Select(r => cat.PickOrdinary(r).Tier!.Value).GroupBy(t => t).ToDictionary(g => g.Key, g => g.Count());
        Assert.That(byTier, Is.EqualTo(new Dictionary<SkinTier, int>
        {
            [SkinTier.White] = 792, [SkinTier.Green] = 540, [SkinTier.Blue] = 360, [SkinTier.Purple] = 90, [SkinTier.Gold] = 18,
        }));
        Assert.That(cat.PickOrdinary(1799).Id, Is.EqualTo("ROD_gold-koi"));
        Assert.Throws<ArgumentOutOfRangeException>(() => cat.PickOrdinary(1800));
        Assert.Throws<ArgumentOutOfRangeException>(() => cat.PickOrdinary(-1));

        // 引擎里普通抽要的随机数范围是 1800，落到 44 就是第 2 件
        var e = Engine(100, Array.Empty<int>());
        var roll = new Roll(44);
        var r = DrawWith(e, "a", 44, roll);
        Assert.That(roll.Bounds, Is.EqualTo(new[] { 1800 }));
        Assert.That(r.Receipt!.SkinId, Is.EqualTo(cat.Pool[1].Id));
        Assert.That(r.Receipt.Guaranteed, Is.False);
    }

    [Test(Description = "B14-51 03 §5：不给随机数时，第 n 抽用档案种子和 draw|n 掷：普通抽在 1800 里取、必新抽在未拥有件数里取")]
    public void Default_dice_is_keyed_by_draw_number()
    {
        var cat = Skins;
        SkinDef Ordinary(ulong s, string key) => cat.PickOrdinary(Dice.Below(s, key, 1800));
        // 选一个"第 1 抽、第 2 抽、键写错"三种结果都不同的种子，换了键的写法逃不掉
        var seed = SeedWhere(s => new[] { Ordinary(s, "draw|1").Id, Ordinary(s, "draw|2").Id, Ordinary(s, "").Id, Ordinary(s, "draw|0").Id }.Distinct().Count() == 4);
        var e = Engine(300, Array.Empty<int>(), seed: seed);
        Assert.That(e.Draw("a", 0).Receipt!.SkinId, Is.EqualTo(Ordinary(seed, "draw|1").Id));
        Assert.That(e.Draw("b", 0).Receipt!.SkinId, Is.EqualTo(Ordinary(seed, "draw|2").Id));

        // 必新抽：已有前 10 件、计数 4，第 1 抽在 80 件未拥有里取
        var pool = cat.Pool;
        SkinDef Fresh(ulong s, string key) => pool[10 + Dice.Below(s, key, 80)];
        var gs = SeedWhere(s => new[] { Fresh(s, "draw|1").Id, Fresh(s, "").Id, Fresh(s, "draw|0").Id }.Distinct().Count() == 3);
        var g = Engine(100, Enumerable.Range(0, 10), streak: 4, seed: gs);
        var r = g.Draw("g", 0).Receipt!;
        Assert.That((r.SkinId, r.Guaranteed), Is.EqualTo((Fresh(gs, "draw|1").Id, true)));
    }

    [Test(Description = "B14-52 WE-06：普通抽包含已拥有的——已有第 1 件、随机数 0，抽到第 1 件、算重复")]
    public void Ordinary_draw_includes_owned()
    {
        var e = Engine(100, new[] { 0 });
        var r = DrawWith(e, "a", 0);
        Assert.That(r.Status, Is.EqualTo(TradeStatus.Ok));
        Assert.That(r.Receipt!.SkinId, Is.EqualTo(Skins.Pool[0].Id));
        Assert.That(r.Receipt.Duplicate, Is.True);
    }

    [Test(Description = "B14-53 09、WEB-DEC-08：余额 99 不能抽，余额、持有、计数、抽奖序号、账本都不变；余额 100 扣到 0、得到一件")]
    public void Draw_cost_boundary()
    {
        var poor = Engine(99, new[] { 3 }, streak: 2);
        var r = DrawWith(poor, "p", 7);
        Assert.That(r.Status, Is.EqualTo(TradeStatus.NotEnoughCoins));
        Assert.That(r.Receipt, Is.Null);
        Assert.That((poor.Profile.Coins, poor.Profile.DuplicateStreak, poor.Profile.DrawSeq), Is.EqualTo((99, 2, 0L)));
        Assert.That(poor.Profile.OwnedSkins, Is.EqualTo(new[] { Skins.Pool[3].Id }));
        Assert.That(poor.Profile.Ledger, Is.Empty);

        var exact = Engine(100, Array.Empty<int>());
        var ok = DrawWith(exact, "e", 7);
        Assert.That(ok.Status, Is.EqualTo(TradeStatus.Ok));
        Assert.That(exact.Profile.Coins, Is.EqualTo(0));
        Assert.That(exact.Profile.OwnedSkins, Is.EqualTo(new[] { Skins.Pool[0].Id }));
        Assert.That((ok.Receipt!.Delta, ok.Receipt.BalanceAfter, ok.Receipt.Kind), Is.EqualTo((-100, 0, LedgerKind.Draw)));
    }

    [Test(Description = "B14-54 WE-08：余额 100 抽到已有的——余额 20，重复计数 +1，持有不变、没有副本；回执记 -80")]
    public void Duplicate_refunds_twenty()
    {
        var e = Engine(100, new[] { 5 }, streak: 1);
        var r = DrawWith(e, "d", 5 * 44);
        Assert.That(r.Receipt!.SkinId, Is.EqualTo(Skins.Pool[5].Id));
        Assert.That(e.Profile.Coins, Is.EqualTo(20));
        Assert.That(e.Profile.DuplicateStreak, Is.EqualTo(2));
        Assert.That(e.Profile.OwnedSkins, Is.EqualTo(new[] { Skins.Pool[5].Id }));
        Assert.That((r.Receipt.Duplicate, r.Receipt.Delta, r.Receipt.BalanceAfter, r.Receipt.Guaranteed), Is.EqualTo((true, -80, 20, false)));
    }

    [Test(Description = "B14-55 09：重复计数 3 时抽到新的——持有 +1，计数回到 0，不返币")]
    public void New_item_resets_streak()
    {
        var e = Engine(150, new[] { 0 }, streak: 3);
        var r = DrawWith(e, "n", 44);
        Assert.That(r.Receipt!.SkinId, Is.EqualTo(Skins.Pool[1].Id));
        Assert.That(e.Profile.OwnedSkins, Is.EquivalentTo(new[] { Skins.Pool[0].Id, Skins.Pool[1].Id }));
        Assert.That(e.Profile.DuplicateStreak, Is.EqualTo(0));
        Assert.That(e.Profile.Coins, Is.EqualTo(50));
        Assert.That((r.Receipt.Duplicate, r.Receipt.Delta), Is.EqualTo((false, -100)));
    }

    [Test(Description = "B14-56 WE-08：已有 10 件、计数 3，第 4 次重复仍返 20、计数变 4；下一抽从未拥有的 80 件里等概率取——随机数 0 得未拥有第 1 件、79 得第 80 件，80 个随机数各对一件，不看品阶")]
    public void Fifth_draw_is_new_and_uniform()
    {
        var pool = Skins.Pool;
        PlayEngine Fourth()
        {
            var e = Engine(300, Enumerable.Range(0, 10), streak: 3);
            var dup = DrawWith(e, "d4", 0);
            Assert.That((dup.Receipt!.Duplicate, dup.Receipt.Delta), Is.EqualTo((true, -80)));
            Assert.That(e.Profile.Coins, Is.EqualTo(220));
            Assert.That(e.Profile.DuplicateStreak, Is.EqualTo(4));
            Assert.That(e.NextDrawGuaranteed, Is.True);
            return e;
        }

        var first = Fourth();
        var roll = new Roll(0);
        var r0 = DrawWith(first, "d5", 0, roll);
        Assert.That(roll.Bounds, Is.EqualTo(new[] { 80 }), "范围是未拥有件数，不是 1800");
        Assert.That(r0.Receipt!.SkinId, Is.EqualTo(pool[10].Id));
        Assert.That((r0.Receipt.Guaranteed, r0.Receipt.Duplicate, r0.Receipt.Delta), Is.EqualTo((true, false, -100)));
        Assert.That(first.Profile.DuplicateStreak, Is.EqualTo(0));
        Assert.That(first.NextDrawGuaranteed, Is.False);

        Assert.That(DrawWith(Fourth(), "d5", 79).Receipt!.SkinId, Is.EqualTo(pool[89].Id));
        // 80 个随机数正好把 80 件未拥有各取一次：金和白机会一样
        var got = Enumerable.Range(0, 80).Select(i => DrawWith(Fourth(), "d5", i).Receipt!.SkinId).ToList();
        Assert.That(got, Is.EqualTo(pool.Skip(10).Select(s => s.Id)));
    }

    [Test(Description = "B14-57 WE-08：计数 3 时还是普通抽——随机数 0（第 1 件已拥有）按普通权重抽到第 1 件、算重复，不是保底")]
    public void Streak_three_is_still_ordinary()
    {
        var e = Engine(100, new[] { 0 }, streak: 3);
        Assert.That(e.NextDrawGuaranteed, Is.False);
        var roll = new Roll(0);
        var r = DrawWith(e, "a", 0, roll);
        Assert.That(roll.Bounds, Is.EqualTo(new[] { 1800 }));
        Assert.That((r.Receipt!.SkinId, r.Receipt.Duplicate, r.Receipt.Guaranteed), Is.EqualTo((Skins.Pool[0].Id, true, false)));
        Assert.That(e.Profile.DuplicateStreak, Is.EqualTo(4));
    }

    [Test(Description = "B14-58 WE-08：已有 89 件、计数 4，这一抽一定是剩下那件；之后 90 件全有")]
    public void Last_item_by_guarantee()
    {
        var pool = Skins.Pool;
        var e = Engine(100, Enumerable.Range(0, 90).Where(i => i != 50), streak: 4);
        Assert.That(e.AllOwned, Is.False, "还差一件");
        Assert.That(e.Unowned.Select(s => s.Id), Is.EqualTo(new[] { pool[50].Id }));
        var r = e.Draw("last", 0);
        Assert.That((r.Receipt!.SkinId, r.Receipt.Guaranteed, r.Receipt.Duplicate), Is.EqualTo((pool[50].Id, true, false)));
        Assert.That(e.AllOwned, Is.True);
        Assert.That(e.Profile.OwnedSkins, Has.Count.EqualTo(90));
    }

    [Test(Description = "B14-59 WE-08：90 件全有、余额 500，请求抽一次被拒绝，余额、计数、抽奖序号、账本都不变")]
    public void All_owned_refuses_without_charge()
    {
        var e = Engine(500, Enumerable.Range(0, 90), streak: 2);
        Assert.That(e.AllOwned, Is.True);
        Assert.That(e.Unowned, Is.Empty);
        var r = DrawWith(e, "a", 0);
        Assert.That(r.Status, Is.EqualTo(TradeStatus.AllOwned));
        Assert.That((e.Profile.Coins, e.Profile.DuplicateStreak, e.Profile.DrawSeq), Is.EqualTo((500, 2, 0L)));
        Assert.That(e.Profile.Ledger, Is.Empty);
    }

    [Test(Description = "B14-100 09：同一请求号提交两次只扣一次、只发一件、回同一张回执；保存失败丢掉副本后余额、持有、计数都是抽之前，用同一请求号重试得到同一件")]
    public void Draw_is_atomic_and_idempotent()
    {
        var e = Engine(100, Array.Empty<int>(), seed: 9);
        var first = e.Draw("op", 0);
        var again = e.Draw("op", 0);
        Assert.That(again.Status, Is.EqualTo(TradeStatus.AlreadyDone));
        Assert.That(again.Receipt, Is.SameAs(first.Receipt));
        Assert.That(e.Profile.Coins, Is.EqualTo(0));
        Assert.That(e.Profile.OwnedSkins, Has.Count.EqualTo(1));
        Assert.That(e.Profile.DrawSeq, Is.EqualTo(1));
        Assert.That(e.Profile.Ledger, Has.Count.EqualTo(1));

        // 网页的事务：在副本上抽，保存失败就丢掉副本（PetSession.TransactAsync），原档一点没动
        var orig = Engine(240, new[] { 4 }, streak: 3, seed: 9);
        var saved = JsonSerializer.Serialize(orig.Profile, Json);
        var copy = new PlayEngine(JsonSerializer.Deserialize<Profile>(saved, Json)!, Fish, Skins);
        var lost = copy.Draw("op", 0);
        Assert.That(lost.Status, Is.EqualTo(TradeStatus.Ok));
        Assert.That(JsonSerializer.Serialize(orig.Profile, Json), Is.EqualTo(saved), "保存失败：原档不变");
        var retry = orig.Draw("op", 0);
        Assert.That((retry.Receipt!.SkinId, retry.Receipt.Delta), Is.EqualTo((lost.Receipt!.SkinId, lost.Receipt.Delta)), "重试是同一抽");
        Assert.That(JsonSerializer.Serialize(orig.Profile, Json), Is.EqualTo(JsonSerializer.Serialize(copy.Profile, Json)));
    }

    [Test(Description = "B14-101 09：抽到新帽子不自动装备，帽子位置仍是原来的（基础帽、或已经戴着的那顶）")]
    public void Draw_does_not_equip()
    {
        var e = Engine(300, Array.Empty<int>());
        Assert.That(DrawWith(e, "a", 0).Receipt!.SkinId, Is.EqualTo("HAT_white-dawn"));
        Assert.That(e.EquippedId(SkinCategory.Hat), Is.EqualTo("BASE_HAT"));
        Assert.That(e.Equip("HAT_white-dawn"), Is.True);
        Assert.That(DrawWith(e, "b", 3 * 44).Receipt!.SkinId, Is.EqualTo("HAT_white-knit"));
        Assert.That(e.EquippedId(SkinCategory.Hat), Is.EqualTo("HAT_white-dawn"));
        Assert.That((e.EquippedId(SkinCategory.Cloth), e.EquippedId(SkinCategory.Rod)), Is.EqualTo(("BASE_CLOTH", "BASE_ROD")));
    }

    // ---------- 角色和装备 ----------

    [Test(Description = "B14-102 WE-07：新档依次选 F01—F06 都能选、不花钱、存档读回还在；F07、空、小写 f02 被拒，角色不变")]
    public void Six_roles_are_free()
    {
        var e = NewEngine();
        e.Profile.Coins = 37;
        Assert.That((e.Role, e.Profile.RoleChosen), Is.EqualTo(("F01", false)));
        foreach (var role in new[] { "F01", "F02", "F03", "F04", "F05", "F06" })
        {
            Assert.That(e.SelectRole(role), Is.True, role);
            Assert.That((e.Role, e.Profile.Role, e.Profile.RoleChosen, e.Profile.Coins), Is.EqualTo((role, role, true, 37)), role);
            var back = JsonSerializer.Deserialize<Profile>(JsonSerializer.Serialize(e.Profile, Json), Json)!;
            PlayEngine.Upgrade(back, Skins);
            Assert.That((back.Role, back.RoleChosen), Is.EqualTo((role, true)), role + " 读回");
        }
        e.SelectRole("F03");
        foreach (var bad in new[] { "F07", "", "f02", "F00" })
        {
            Assert.That(e.SelectRole(bad), Is.False, bad);
            Assert.That(e.Role, Is.EqualTo("F03"), bad);
        }
        var fresh = NewEngine();
        Assert.That(fresh.SelectRole("F07"), Is.False);
        Assert.That(fresh.Profile.RoleChosen, Is.False, "选错不算选过");
    }

    /// <summary>拥有帽 A、衣 B、竿 C。</summary>
    private const string HatA = "HAT_green-frog", ClothB = "CLOTH_blue-chart", RodC = "ROD_gold-koi";

    private static PlayEngine Dressed()
    {
        var e = NewEngine();
        e.Profile.OwnedSkins.AddRange(new[] { HatA, ClothB, RodC });
        return e;
    }

    private static (string, string, string) Outfit(PlayEngine e) =>
        (e.EquippedId(SkinCategory.Hat), e.EquippedId(SkinCategory.Cloth), e.EquippedId(SkinCategory.Rod));

    [Test(Description = "B14-63 WE-07：帽、衣、竿各装一件、各自记着；换一个部位不动另两个；帽子能换回基础")]
    public void Three_slots_are_independent()
    {
        var e = Dressed();
        Assert.That(e.Equip(HatA), Is.True);
        Assert.That(Outfit(e), Is.EqualTo((HatA, "BASE_CLOTH", "BASE_ROD")));
        Assert.That(e.Equip(ClothB), Is.True);
        Assert.That(Outfit(e), Is.EqualTo((HatA, ClothB, "BASE_ROD")));
        Assert.That(e.Equip(SkinCategory.Rod, RodC), Is.True);
        Assert.That(Outfit(e), Is.EqualTo((HatA, ClothB, RodC)));
        Assert.That(e.Equip("BASE_HAT"), Is.True);
        Assert.That(Outfit(e), Is.EqualTo(("BASE_HAT", ClothB, RodC)));
        Assert.That(e.Profile.Equipped, Is.EquivalentTo(new Dictionary<string, string> { ["Hat"] = "BASE_HAT", ["Cloth"] = ClothB, ["Rod"] = RodC }));
        e.Profile.Equipped.Remove("Cloth");
        Assert.That(e.EquippedId(SkinCategory.Cloth), Is.EqualTo("BASE_CLOTH"), "缺这个部位时按基础");
    }

    [Test(Description = "B14-64 WE-07 反例：没有的帽 D 不能装；帽子装到衣服位置、基础衣装到帽子位置、不认识的 ID 都被拒，装备不变")]
    public void Cannot_equip_unowned_or_wrong_slot()
    {
        var e = Dressed();
        e.Equip(HatA);
        e.Equip(ClothB);
        var before = Outfit(e);
        Assert.That(e.Owns("HAT_purple-moth"), Is.False);
        Assert.That(e.Equip("HAT_purple-moth"), Is.False, "没有帽 D");
        Assert.That(e.Equip(SkinCategory.Hat, "HAT_purple-moth"), Is.False);
        Assert.That(e.Equip(SkinCategory.Cloth, HatA), Is.False, "帽子装到衣服位置");
        Assert.That(e.Equip(SkinCategory.Hat, "BASE_CLOTH"), Is.False, "基础衣装到帽子位置");
        Assert.That(e.Equip("NOPE"), Is.False);
        Assert.That(e.Equip(SkinCategory.Rod, "NOPE"), Is.False);
        Assert.That(e.Owns("NOPE"), Is.False);
        Assert.That(Outfit(e), Is.EqualTo(before));
        Assert.That(e.Owns("BASE_ROD") && e.Owns(RodC), Is.True);
    }

    [Test(Description = "B14-65 WE-07：F01 装着帽 A、衣 B、竿 C 换成 F04，三件 ID 不变、持有不变（一件六只通用）")]
    public void Role_change_keeps_outfit()
    {
        var e = Dressed();
        e.Equip(HatA);
        e.Equip(ClothB);
        e.Equip(RodC);
        var owned = e.Profile.OwnedSkins.ToList();
        Assert.That(e.SelectRole("F04"), Is.True);
        Assert.That(e.Role, Is.EqualTo("F04"));
        Assert.That(Outfit(e), Is.EqualTo((HatA, ClothB, RodC)));
        Assert.That(e.Profile.OwnedSkins, Is.EqualTo(owned));
        Assert.That(e.Owns(HatA) && e.Owns(ClothB) && e.Owns(RodC), Is.True);
    }

    [Test(Description = "B14-66 WE-07 不变量：换角色、穿金整套前后，同样的路亚输入和手竿时间出同样的鱼（事件号、鱼种、体长），鱼价、鱼缸容量、下一节点逐项相等")]
    public void Cosmetics_do_not_change_outcomes()
    {
        string Run(bool dressUp)
        {
            var e = NewEngine(11);
            if (dressUp)
            {
                e.Profile.OwnedSkins.AddRange(Skins.Pool.Select(s => s.Id));
                e.Equip("HAT_gold-crane");
                e.Equip("CLOTH_gold-crane");
                e.Equip("ROD_gold-crane");
                e.SelectRole("F05");
            }
            for (int i = 0; i < 2500; i++) e.Input(FishingMode.Lure, M1, 0);
            for (int i = 0; i < 18; i++) e.AddPoleTime(M2, CaptureRules.PoleMaxCheckGapMs, 0);
            var q = e.QuoteSale(e.InBasket.Select(f => f.Id).ToList());
            return string.Join(",", e.Profile.Fish.Select(f => $"{f.CatchEventId}:{f.SpeciesId}:{f.LengthMm}")) + "|" + q.Total + "|"
                + e.Profile.Tanks[0].Capacity + "|" + e.NextNode(FishingMode.Lure, M1) + "|" + e.PoleElapsed(M2);
        }
        var plain = Run(false);
        Assert.That(plain, Does.Contain("catch|pole|map2|"), "两种来源都出过鱼");
        Assert.That(Run(true), Is.EqualTo(plain));
    }

    // ---------- 旧档迁移 ----------

    private static readonly string[] Legacy16 =
    {
        "BASE_CHAR", "BASE_ROD", "BASE_GLOVE", "BASE_SCENE",
        "WEB_CHAR_01", "WEB_CHAR_02", "WEB_CHAR_03", "WEB_ROD_01", "WEB_ROD_02", "WEB_ROD_03",
        "WEB_GLOVE_01", "WEB_GLOVE_02", "WEB_GLOVE_03", "WEB_SCENE_01", "WEB_SCENE_02", "WEB_SCENE_03",
    };

    /// <summary>
    /// 一份 B12 版本（版本 2）的档：16 件旧外观全有，装着 WEB_CHAR_02、WEB_ROD_01、WEB_GLOVE_03、WEB_SCENE_02，金币 345、重复计数 streak，
    /// 有鱼篓、鱼缸、背景、纪录、各玩法进度、出售和旧抽奖回执，没有角色字段。
    /// </summary>
    private static string B12ProfileJson(int streak = 2)
    {
        var e = NewEngine(77);
        for (int i = 0; i < 1600; i++) e.Input(FishingMode.Lure, M1, 10);
        for (int i = 0; i < 120; i++) e.Input(FishingMode.Wade, M2, 20);
        e.AddPoleTime(M2, 60000, 30);
        var a = e.DevInjectFish(M1, 40);
        var b = e.DevInjectFish(M2, 50);
        e.Collect(a.Id, PlayEngine.FirstTankId);
        e.SetBackground(PlayEngine.FirstTankId);
        e.DevAddCoins(500, 60);
        e.Sell("s1", new[] { b.Id }, e.QuoteSale(new[] { b.Id }).Total, 70);
        var n = JsonNode.Parse(JsonSerializer.Serialize(e.Profile, Json))!.AsObject();
        n["Schema"] = 2;
        n.Remove("Role");
        n.Remove("RoleChosen");
        n["Coins"] = 345;
        n["DuplicateStreak"] = streak;
        n["DrawSeq"] = 5;
        n["OwnedSkins"] = new JsonArray(Legacy16.Select(x => (JsonNode)JsonValue.Create(x)!).ToArray());
        n["Equipped"] = new JsonObject { ["Character"] = "WEB_CHAR_02", ["Rod"] = "WEB_ROD_01", ["Glove"] = "WEB_GLOVE_03", ["Scene"] = "WEB_SCENE_02" };
        var ledger = n["Ledger"]!.AsArray();
        ledger.Add(new JsonObject
        {
            ["Id"] = "R90", ["OpId"] = "draw-old-1", ["Kind"] = "Draw", ["AtMs"] = 80, ["Delta"] = -100, ["BalanceAfter"] = 425,
            ["Lines"] = new JsonArray(), ["SkinId"] = "WEB_CHAR_02", ["Duplicate"] = false, ["Guaranteed"] = false,
        });
        ledger.Add(new JsonObject
        {
            ["Id"] = "R91", ["OpId"] = "draw-old-2", ["Kind"] = "Draw", ["AtMs"] = 90, ["Delta"] = -80, ["BalanceAfter"] = 345,
            ["Lines"] = new JsonArray(), ["SkinId"] = "WEB_GLOVE_03", ["Duplicate"] = true, ["Guaranteed"] = false,
        });
        n["NextLedgerSeq"] = 92;
        return n.ToJsonString();
    }

    /// <summary>读档：反序列化、升级（ProfileStore.LoadAsync 的做法）。</summary>
    private static Profile Load(string json)
    {
        var p = JsonSerializer.Deserialize<Profile>(json, Json)!;
        PlayEngine.Upgrade(p, Skins);
        return p;
    }

    /// <summary>去掉外观、角色和版本号以后的整份档，用来比"别的项逐项相等"。</summary>
    private static string Rest(string json)
    {
        var n = JsonNode.Parse(json)!.AsObject();
        foreach (var k in new[] { "Schema", "OwnedSkins", "Equipped", "Role", "RoleChosen" }) n.Remove(k);
        return n.ToJsonString();
    }

    [Test(Description = "B14-67 WE-09：B12 版本存档载入后新池持有 0 件、穿基础三件、没有手套和场景；金币 345 不补不扣；账本、鱼获、收藏、各玩法进度逐项相等；重复计数仍 2；角色 F01、还没选过")]
    public void Legacy_profile_is_migrated()
    {
        var json = B12ProfileJson();
        var p = Load(json);
        Assert.That(p.Schema, Is.EqualTo(3));
        Assert.That(PlayEngine.Validate(p, Fish, Skins), Is.Null);
        Assert.That(p.OwnedSkins, Is.Empty);
        Assert.That(p.Equipped, Is.EquivalentTo(new Dictionary<string, string> { ["Hat"] = "BASE_HAT", ["Cloth"] = "BASE_CLOTH", ["Rod"] = "BASE_ROD" }));
        Assert.That((p.Coins, p.DuplicateStreak, p.DrawSeq), Is.EqualTo((345, 2, 5L)));
        Assert.That((p.Role, p.RoleChosen), Is.EqualTo(("F01", false)));
        var e = new PlayEngine(p, Fish, Skins);
        Assert.That(e.Unowned, Has.Count.EqualTo(90));
        Assert.That(Legacy16.Where(id => id != "BASE_ROD").Any(e.Owns), Is.False, "旧外观一件都不算拥有");
        Assert.That(e.Owns("BASE_ROD"), Is.True, "BASE_ROD 本来就是基础竿（09 旧档表），照样能穿");
        Assert.That(e.Role, Is.EqualTo("F01"));
        Assert.That(Rest(JsonSerializer.Serialize(p, Json)), Is.EqualTo(Rest(json)), "除外观和角色外逐项相等");
        Assert.That(p.Fish, Has.Count.GreaterThan(2));
        Assert.That(p.BackgroundTankId, Is.EqualTo(PlayEngine.FirstTankId));
        Assert.That(e.CycleCount(FishingMode.Wade, M2), Is.EqualTo(120), "冻结的摸鱼进度也留着");
    }

    [Test(Description = "B14-68 WE-09：迁移只做一次——迁移后保存再载入结果相同；抽到 1 件新品保存再载入，新品还在、没有被再清一次")]
    public void Migration_runs_once()
    {
        var once = Load(B12ProfileJson());
        var saved = JsonSerializer.Serialize(once, Json);
        var twice = Load(saved);
        Assert.That(JsonSerializer.Serialize(twice, Json), Is.EqualTo(saved));

        var e = new PlayEngine(twice, Fish, Skins);
        Assert.That(e.SelectRole("F06"), Is.True);
        var got = DrawWith(e, "new", 1799).Receipt!.SkinId!;
        Assert.That(e.Equip(got), Is.True);
        var after = Load(JsonSerializer.Serialize(e.Profile, Json));
        Assert.That(after.OwnedSkins, Is.EqualTo(new[] { "ROD_gold-koi" }));
        Assert.That(after.Equipped["Rod"], Is.EqualTo("ROD_gold-koi"));
        Assert.That((after.Role, after.RoleChosen, after.Coins), Is.EqualTo(("F06", true, 245)));
    }

    [Test(Description = "B14-69 09：旧档带着重复计数 4，迁移后第一抽是保底——从 90 件里等概率取、得到新的、计数清零")]
    public void Legacy_streak_four_guarantees()
    {
        var p = Load(B12ProfileJson(streak: 4));
        var e = new PlayEngine(p, Fish, Skins);
        Assert.That(e.NextDrawGuaranteed, Is.True);
        var roll = new Roll(57);
        var r = DrawWith(e, "first", 57, roll);
        Assert.That(roll.Bounds, Is.EqualTo(new[] { 90 }));
        Assert.That((r.Receipt!.SkinId, r.Receipt.Guaranteed, r.Receipt.Duplicate), Is.EqualTo((Skins.Pool[57].Id, true, false)));
        Assert.That(p.DuplicateStreak, Is.EqualTo(0));
    }

    [Test(Description = "B14-70 09：旧抽奖扣币、返币记录迁移后都在、可查；没有新增任何补发或扣款记录")]
    public void Legacy_receipts_are_kept()
    {
        var json = B12ProfileJson();
        var before = JsonSerializer.Deserialize<Profile>(json, Json)!;
        var p = Load(json);
        Assert.That(JsonSerializer.Serialize(p.Ledger, Json), Is.EqualTo(JsonSerializer.Serialize(before.Ledger, Json)));
        Assert.That(p.NextLedgerSeq, Is.EqualTo(92));
        var draws = p.Ledger.Where(l => l.Kind == LedgerKind.Draw).Select(l => (l.OpId, l.SkinId, l.Delta)).ToList();
        Assert.That(draws, Is.EqualTo(new[] { ("draw-old-1", (string?)"WEB_CHAR_02", -100), ("draw-old-2", "WEB_GLOVE_03", -80) }));
        // 旧回执的操作号再提交也只回那张旧回执，不重发、不扣钱
        var e = new PlayEngine(p, Fish, Skins);
        var again = e.Draw("draw-old-1", 0);
        Assert.That(again.Status, Is.EqualTo(TradeStatus.AlreadyDone));
        Assert.That((p.Coins, p.OwnedSkins.Count, p.Ledger.Count), Is.EqualTo((345, 0, before.Ledger.Count)));
    }

    [Test(Description = "B14-71 09：新档持有 0 件、穿基础帽衣竿、角色 F01 且还没选过；基础件算能穿")]
    public void New_profile_wardrobe()
    {
        var p = PlayEngine.NewProfile("abc", 3, Skins);
        Assert.That(p.Schema, Is.EqualTo(3));
        Assert.That(p.OwnedSkins, Is.Empty);
        Assert.That(p.Equipped, Is.EquivalentTo(new Dictionary<string, string> { ["Hat"] = "BASE_HAT", ["Cloth"] = "BASE_CLOTH", ["Rod"] = "BASE_ROD" }));
        Assert.That((p.Role, p.RoleChosen), Is.EqualTo(("F01", false)));
        Assert.That(PlayEngine.Validate(p, Fish, Skins), Is.Null);
        var e = new PlayEngine(p, Fish, Skins);
        Assert.That(e.Owns("BASE_HAT") && e.Owns("BASE_CLOTH") && e.Owns("BASE_ROD"), Is.True);
        Assert.That(e.Unowned, Has.Count.EqualTo(90));
        Assert.That(e.AllOwned, Is.False);
    }

    [Test(Description = "B14-72 09 持久化：外观数据坏了逐项回落——装备栏不认识的、部位不对的、没拥有的回到基础，认得的那件留着；持有里不认识的、基础件、重复的丢掉；旧部位去掉；角色坏了回 F01 再给一次选择；别的项不受影响")]
    public void Broken_wardrobe_falls_back()
    {
        var good = NewEngine(4);
        good.DevAddCoins(260, 0);
        good.DevInjectFish(M1, 0);
        var p = good.Profile;
        p.OwnedSkins = new List<string> { "HAT_green-frog", "NOPE", "HAT_green-frog", "BASE_ROD", "CLOTH_gold-sun", "WEB_CHAR_01" };
        p.Equipped = new Dictionary<string, string> { ["Hat"] = "HAT_nope", ["Cloth"] = "CLOTH_gold-sun", ["Rod"] = "HAT_green-frog", ["Glove"] = "WEB_GLOVE_03" };
        p.Role = "F09";
        p.RoleChosen = true;
        var json = JsonSerializer.Serialize(p, Json);
        var back = Load(json);
        Assert.That(PlayEngine.Validate(back, Fish, Skins), Is.Null, "坏外观不拒绝整份档");
        Assert.That(back.OwnedSkins, Is.EqualTo(new[] { "HAT_green-frog", "CLOTH_gold-sun" }));
        Assert.That(back.Equipped, Is.EquivalentTo(new Dictionary<string, string> { ["Hat"] = "BASE_HAT", ["Cloth"] = "CLOTH_gold-sun", ["Rod"] = "BASE_ROD" }));
        Assert.That((back.Role, back.RoleChosen), Is.EqualTo(("F01", false)));
        Assert.That(Rest(JsonSerializer.Serialize(back, Json)), Is.EqualTo(Rest(json)), "别的项不动");

        // 装着存在但没拥有的、缺一个部位；角色好的不动
        var q = NewEngine(4).Profile;
        q.OwnedSkins.Add("ROD_blue-chart");
        q.Equipped = new Dictionary<string, string> { ["Hat"] = "HAT_blue-chart", ["Rod"] = "ROD_blue-chart" };
        q.Role = "F04";
        q.RoleChosen = true;
        PlayEngine.Upgrade(q, Skins);
        Assert.That(q.Equipped, Is.EquivalentTo(new Dictionary<string, string> { ["Hat"] = "BASE_HAT", ["Cloth"] = "BASE_CLOTH", ["Rod"] = "ROD_blue-chart" }));
        Assert.That((q.Role, q.RoleChosen), Is.EqualTo(("F04", true)));

        // 角色是空的
        var r = NewEngine(4).Profile;
        r.Role = null!;
        r.RoleChosen = true;
        PlayEngine.Upgrade(r, Skins);
        Assert.That((r.Role, r.RoleChosen), Is.EqualTo(("F01", false)));

        // 没经过读档修的也不会显示成坏角色
        var raw = NewEngine(4);
        raw.Profile.Role = "X";
        Assert.That(raw.Role, Is.EqualTo("F01"));

        // 缺字段的不修、不出错，交给读档检查拒绝
        foreach (var (name, breakIt) in new (string, Action<Profile>)[] { ("缺持有", x => x.OwnedSkins = null!), ("缺装备", x => x.Equipped = null!) })
        {
            var x = NewEngine(4).Profile;
            breakIt(x);
            Assert.DoesNotThrow(() => PlayEngine.Upgrade(x, Skins), name);
            Assert.That(PlayEngine.Validate(x, Fish, Skins), Is.EqualTo("存档缺字段"), name);
        }
        Assert.DoesNotThrow(() => PlayEngine.Upgrade(null, Skins));
    }
}
