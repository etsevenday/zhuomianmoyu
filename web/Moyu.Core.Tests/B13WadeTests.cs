using System.Text.Json;
using Moyu.Core.Desktop;
using Moyu.Core.Engine;
using Moyu.Core.Play;
using Moyu.Core.Scene;
using Moyu.Core.State;

namespace Moyu.Core.Tests;

/// <summary>
/// B13 用例表里的暂停摸鱼（Q35，09 Q34"旧档与模式"）：可选模式只有路亚、手竿；旧档在摸鱼的回到路亚、安排岸位，
/// 摸鱼进度保留并冻结，不补算、不转给路亚，迁移只做一次。
/// </summary>
public class B13WadeTests
{
    private static readonly MapCatalog Maps = MapCatalog.Create();
    private static readonly DesktopLayout Layout = new();
    private const string M1 = MapCatalog.Pond;
    private const string M2 = MapCatalog.Stream;
    private const string M3 = MapCatalog.Bay;
    /// <summary>map1 默认安排的岸位（锚点 350、那条竖线穿过岸区的中点）。</summary>
    private const double PondDefaultY = 478.0993;

    /// <summary>一份旧玩法档：三张图都有摸鱼进度（map1 137/200），路亚 map1 42、手竿 map2 10 分钟，有鱼有币。</summary>
    private static Profile OldProfile()
    {
        var e = new PlayEngine(PlayEngine.NewProfile("p1", 7, SkinCatalog.CreateWardrobe()), FishCatalog.CreateTemporary(), SkinCatalog.CreateWardrobe());
        e.DevInjectFish(M1, 1000);
        e.DevAddCoins(350, 1000);
        var p = e.Profile;
        p.Groups["wade|map1"] = new ProgressGroup { Count = 137, Cycle = 2 };
        p.Groups["wade|map2"] = new ProgressGroup { Count = 55 };
        p.Groups["wade|map3"] = new ProgressGroup { Count = 9, Cycle = 1 };
        p.Groups["lure|map1"] = new ProgressGroup { Count = 42 };
        p.Groups["pole|map2"] = new ProgressGroup { ElapsedMs = 600_000 };
        p.ModeInputs["wade"] = 1337;
        p.ModeInputs["lure"] = 42;
        p.LifetimeInputs = 1379;
        return p;
    }

    private static string Json<T>(T value) => JsonSerializer.Serialize(value);
    private static T Back<T>(string json) => JsonSerializer.Deserialize<T>(json)!;

    /// <summary>网页的载入路径：窗口偏好 + 玩法档（读档前升级、检查）。</summary>
    private static (PetController Pet, PlayEngine Play) Load(PetPrefs prefs, string profileJson)
    {
        var profile = Back<Profile>(profileJson);
        PlayEngine.Upgrade(profile, SkinCatalog.CreateWardrobe());
        Assert.That(PlayEngine.Validate(profile, FishCatalog.CreateTemporary(), SkinCatalog.CreateWardrobe()), Is.Null);
        return (PetController.FromPrefs(Layout, Maps, prefs), new PlayEngine(profile, FishCatalog.CreateTemporary(), SkinCatalog.CreateWardrobe()));
    }

    private static (long Count, long Cycle) Group(Profile p, string key) => p.Groups.TryGetValue(key, out var g) ? (g.Count, g.Cycle) : (0, 0);

    [Test(Description = "B13-80 可选模式只有路亚、手竿；请求切到摸鱼被拒绝，模式、位置、面板都不变")]
    public void Only_lure_and_pole_are_selectable()
    {
        Assert.That(FishingModeExtensions.Selectable, Is.EqualTo(new[] { FishingMode.Lure, FishingMode.Pole }));
        Assert.That(new[] { FishingMode.Lure, FishingMode.Wade, FishingMode.Pole, (FishingMode)7 }.Select(m => m.IsSelectable()), Is.EqualTo(new[] { true, false, true, false }));

        var c = new PetController(Layout, Maps);
        Assert.That(c.ClickScene(new ScenePoint(570, 449)), Is.EqualTo(PlaceResult.Placed));
        c.TogglePanel(Panel.ModeMenu);
        Assert.That(c.SwitchMode(FishingMode.Wade), Is.False);
        Assert.That(c.SwitchMode((FishingMode)7), Is.False);
        Assert.That((c.State.Mode, c.State.Spot, c.State.Panel), Is.EqualTo((FishingMode.Lure, (ScenePoint?)new ScenePoint(570, 449), Panel.ModeMenu)));
        Assert.That(c.SwitchMode(FishingMode.Pole), Is.True);
        Assert.That((c.State.Mode, c.State.Spot, c.State.Panel), Is.EqualTo((FishingMode.Pole, (ScenePoint?)new ScenePoint(570, 449), Panel.None)), "路亚、手竿都在岸上，换了不动");
        Assert.That(c.SwitchMode(FishingMode.Wade), Is.False);
        Assert.That(c.State.Mode, Is.EqualTo(FishingMode.Pole));

        // 选位层面也不让摸鱼站人：岸上、浅水都不算它的区域，也不给它安排
        var map = Maps.Default;
        var planner = new SpotPlanner();
        var water = SpotPlanner.FloatPoint(map, new ScenePoint(570, 449));
        foreach (var p in new[] { new ScenePoint(570, 449), water })
            Assert.That(planner.TryPlace(map, FishingMode.Wade, p, Array.Empty<ScenePoint>()), Is.EqualTo(PlaceResult.NotInArea), $"{p}");
        Assert.That(planner.Arrange(map, FishingMode.Wade, Array.Empty<ScenePoint>()), Is.Null);
    }

    [Test(Description = "B13-81 旧档正在摸鱼（站在浅水、摸鱼进度 137/200）：载入后模式变路亚、安排到岸区 (350, 478.10)；不补算、不把摸鱼进度转给路亚（路亚仍 42）")]
    public void Wading_save_comes_back_as_lure_on_the_shore()
    {
        var map = Maps.Find(M1)!;
        var water = SpotPlanner.FloatPoint(map, new ScenePoint(570, 449));
        Assert.That(map.Shallow.Contains(water), Is.True, "前置：旧落点在浅水");
        var before = Json(OldProfile());
        var (pet, play) = Load(new PetPrefs { Mode = "Wade", MapId = M1, HasSpot = true, SpotX = water.X, SpotY = water.Y }, before);

        Assert.That(pet.State.Mode, Is.EqualTo(FishingMode.Lure));
        Assert.That(pet.State.MapId, Is.EqualTo(M1));
        Assert.That(pet.State.Spot!.Value.X, Is.EqualTo(350));
        Assert.That(pet.State.Spot!.Value.Y, Is.EqualTo(PondDefaultY).Within(0.001));
        Assert.That(map.Shore.Contains(pet.State.Spot!.Value), Is.True);
        Assert.That(Json(play.Profile), Is.EqualTo(before), "玩法档一个字都没改：不补算、不转移");
        Assert.That(play.CycleCount(FishingMode.Lure, M1), Is.EqualTo(42));
        Assert.That(play.CycleCount(FishingMode.Wade, M1), Is.EqualTo(137));
    }

    [TestCase(MapCatalog.Pond, 570, 449, Description = "B13-81 旧档在摸鱼但落点碰巧在岸区里：仍按路亚重新安排（按「安排有效岸位」），map1 回到 (350, 478.10)")]
    [TestCase(MapCatalog.Stream, 790, 437, Description = "B13-81 旧档在摸鱼、地图二、落点碰巧在岸区里：地图不变，按路亚重新安排到 (350, 489.60)")]
    public void Wading_save_is_rearranged_even_on_a_shore_spot(string mapId, double x, double y)
    {
        var c = PetController.FromPrefs(Layout, Maps, new PetPrefs { Mode = "Wade", MapId = mapId, HasSpot = true, SpotX = x, SpotY = y });
        Assert.That((c.State.Mode, c.State.MapId), Is.EqualTo((FishingMode.Lure, mapId)));
        Assert.That(c.State.Spot, Is.Not.EqualTo(new ScenePoint(x, y)));
        Assert.That(c.State.Spot!.Value.X, Is.EqualTo(350));
        Assert.That(c.State.Spot!.Value.Y, Is.EqualTo(mapId == M1 ? PondDefaultY : 489.5982).Within(0.001));
    }

    [Test(Description = "B13-82 旧摸鱼进度冻结：路亚下输入 300 次、保存再载入，三张图的摸鱼进度始终是 137、55、9，不涨、不清")]
    public void Old_wade_progress_is_frozen()
    {
        var (pet, play) = Load(new PetPrefs { Mode = "Wade", MapId = M1, HasSpot = true, SpotX = 420, SpotY = 705 }, Json(OldProfile()));
        for (int i = 0; i < 300; i++)
        {
            var r = play.Input(pet.State.Mode, pet.State.MapId, 2000 + i);
            Assert.That(r.Mode, Is.EqualTo(FishingMode.Lure));
        }
        void AssertFrozen(Profile p, string when)
        {
            Assert.That(Group(p, "wade|map1"), Is.EqualTo((137L, 2L)), when);
            Assert.That(Group(p, "wade|map2"), Is.EqualTo((55L, 0L)), when);
            Assert.That(Group(p, "wade|map3"), Is.EqualTo((9L, 1L)), when);
            Assert.That(p.ModeInputs["wade"], Is.EqualTo(1337), when);
        }
        AssertFrozen(play.Profile, "输入后");
        Assert.That(play.CycleCount(FishingMode.Lure, M1), Is.EqualTo(342), "输入进了路亚");
        var (pet2, play2) = Load(pet.ToPrefs(), Json(play.Profile));
        AssertFrozen(play2.Profile, "保存再载入后");
        Assert.That(play2.CycleCount(FishingMode.Lure, M1), Is.EqualTo(342));
        Assert.That(pet2.State.Mode, Is.EqualTo(FishingMode.Lure));
    }

    [Test(Description = "B13-83 迁移只做一次：迁移后保存、再载入，模式、位置、各进度和上一次载入后相同")]
    public void Migration_is_stable_on_reload()
    {
        var (pet, play) = Load(new PetPrefs { Mode = "Wade", MapId = M3, HasSpot = true, SpotX = 420, SpotY = 705, WindowX = 0.2, WindowY = 0.3 }, Json(OldProfile()));
        var prefs = Json(pet.ToPrefs());
        var profile = Json(play.Profile);
        Assert.That(Back<PetPrefs>(prefs).Mode, Is.EqualTo("Lure"), "存下来的已经是路亚");
        var (again, play2) = Load(Back<PetPrefs>(prefs), profile);
        Assert.That(Json(again.ToPrefs()), Is.EqualTo(prefs));
        Assert.That(Json(play2.Profile), Is.EqualTo(profile));
        Assert.That((again.State.Mode, again.State.MapId, again.State.Spot), Is.EqualTo((pet.State.Mode, M3, pet.State.Spot)));
    }

    [Test(Description = "B13-84 旧档不在摸鱼（手竿、地图二、落点在岸区）：模式仍是手竿、落点不动、手竿计时 10 分钟不变；摸鱼进度保留")]
    public void Pole_save_is_left_alone()
    {
        var before = Json(OldProfile());
        var (pet, play) = Load(new PetPrefs { Mode = "Pole", MapId = M2, HasSpot = true, SpotX = 790, SpotY = 437 }, before);
        Assert.That((pet.State.Mode, pet.State.MapId, pet.State.Spot), Is.EqualTo((FishingMode.Pole, M2, (ScenePoint?)new ScenePoint(790, 437))));
        Assert.That(play.PoleElapsed(M2), Is.EqualTo(600_000));
        Assert.That(Group(play.Profile, "wade|map2"), Is.EqualTo((55L, 0L)));
        Assert.That(Json(play.Profile), Is.EqualTo(before));
    }
}
