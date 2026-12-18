using Moyu.Core.Desktop;
using Moyu.Core.Engine;
using Moyu.Core.Scene;
using Moyu.Core.State;

namespace Moyu.Core.Tests;

/// <summary>
/// B0 用例表（doc/测试用例/B0 第一阶段.md）按覆盖标准补出的内核用例：边界值、反例、不变量、状态组合。
/// </summary>
public class B0CaseTests
{
    private static PetController NewController() =>
        new PetController(new DesktopLayout(), MapCatalog.Create());

    /// <summary>地图一默认安排的岸位：锚点 x 350、那条竖线穿过岸区一段的中点 y 478.10（B13 起；以前占位图是 (330, 565)）。</summary>
    private static void AssertPondDefault(ScenePoint? spot)
    {
        Assert.That(spot, Is.Not.Null);
        Assert.That(spot!.Value.X, Is.EqualTo(350));
        Assert.That(spot.Value.Y, Is.EqualTo(478.0993).Within(0.001));
    }

    [TestCase(1280, 720, 320, 180, Description = "B0-02 TECH-08：1280×720 桌面")]
    [TestCase(1080, 1920, 270, 151.875, Description = "B0-02 TECH-08：竖屏桌面")]
    [TestCase(1920, 300, 448, 252, Description = "B0-02 TECH-08：很矮的桌面按工作区高度收小")]
    public void Window_size_on_other_desktops(double w, double h, double ww, double wh)
    {
        var layout = new DesktopLayout(w, h);
        Assert.That(layout.WindowWidth, Is.EqualTo(ww).Within(1e-9));
        Assert.That(layout.WindowHeight, Is.EqualTo(wh).Within(1e-9));
        Assert.That(layout.WindowHeight, Is.LessThanOrEqualTo(layout.WorkAreaHeight));
    }

    [TestCase(0, 1080, Description = "B0-02 桌面宽为 0")]
    [TestCase(1920, 0, Description = "B0-02 桌面高为 0")]
    [TestCase(-1, 1080, Description = "B0-02 桌面宽为负")]
    public void Invalid_desktop_size_is_rejected(double w, double h)
    {
        Assert.Throws<System.ArgumentOutOfRangeException>(() => new DesktopLayout(w, h));
    }

    [Test(Description = "B0-03 UI-01：恰好贴住工作区右下角不被挪动，再多半像素就夹回")]
    public void Window_clamp_exact_edges()
    {
        var c = NewController();
        Assert.That(c.MoveWindow(1440, 762), Is.EqualTo(new WindowPosition(1440, 762)));
        Assert.That(c.MoveWindow(1440.5, 762.5), Is.EqualTo(new WindowPosition(1440, 762)));
        Assert.That(c.MoveWindow(0, 0), Is.EqualTo(new WindowPosition(0, 0)));
    }

    // B13 起（Q36 选 A）岸区是多边形、只看脚点，不再有装饰禁入块，也不要求占地框整个在区域里，浅水不站人（Q35）：
    // 原来按荷花茎、大荷叶、区域左右端、浅水上下沿算的 B0-18 边界作废，由 B13-06、07、08、17 取代。

    [Test(Description = "B0-21 09 §4.2：整片区域都放不下时安排失败，不硬塞；之后单击也不会落座，换模式再试仍失败")]
    public void Arrange_fails_when_area_is_full()
    {
        // 岸区退化成一条线（没有面积）：哪个点都不在里面
        var map = MapDef.InCanvas("full", "满", new[] { new ScenePoint(40, 565), new ScenePoint(800, 565), new ScenePoint(1560, 565) },
            new[] { new ScenePoint(40, 650), new ScenePoint(1560, 650), new ScenePoint(1560, 760), new ScenePoint(40, 760) }, 330);
        var c = new PetController(new DesktopLayout(), new MapCatalog(new[] { map }));
        Assert.That(c.State.Spot, Is.Null);
        Assert.That(c.ClickScene(new ScenePoint(800, 565)), Is.EqualTo(PlaceResult.NotInArea));
        Assert.That(c.State.Spot, Is.Null);
        Assert.That(c.ToPrefs().HasSpot, Is.False);
        Assert.That(c.SwitchMode(FishingMode.Pole), Is.True);
        Assert.That(c.State.Spot, Is.Null);
    }

    [Test(Description = "B0-21 房间里安排失败（落点为空）后回到单人：换模式时再安排一次；已有落点时换模式不动")]
    public void Switching_mode_retries_a_failed_arrangement()
    {
        var c = NewController();
        c.ApplyRoomPlacement(MapCatalog.Stream, FishingMode.Lure, null);
        Assert.That(c.State.Spot, Is.Null);
        c.SwitchMode(FishingMode.Pole);
        Assert.That(c.State.Spot!.Value.X, Is.EqualTo(350));
        Assert.That(c.State.Spot!.Value.Y, Is.EqualTo(489.5982).Within(0.001));
        Assert.That(c.ClickScene(new ScenePoint(790, 437)), Is.EqualTo(PlaceResult.Placed));
        c.SwitchMode(FishingMode.Lure);
        Assert.That(c.State.Spot, Is.EqualTo(new ScenePoint(790, 437)));
    }

    [Test(Description = "B0-23 PLAY-01：选当前模式只关菜单，不重新安排")]
    public void Switching_to_current_mode_changes_nothing()
    {
        var c = NewController();
        Assert.That(c.ClickScene(new ScenePoint(570, 449)), Is.EqualTo(PlaceResult.Placed));
        c.TogglePanel(Panel.ModeMenu);
        Assert.That(c.SwitchMode(FishingMode.Lure), Is.True);
        Assert.That(c.State.Mode, Is.EqualTo(FishingMode.Lure));
        Assert.That(c.State.Spot, Is.EqualTo(new ScenePoint(570, 449)));
        Assert.That(c.State.Panel, Is.EqualTo(Panel.None));
    }

    [Test(Description = "B0-24 UI-05/CONTENT-07：切地图、关地图面板都不改当前模式")]
    public void Map_change_keeps_mode()
    {
        var c = NewController();
        c.SwitchMode(FishingMode.Pole);
        c.TogglePanel(Panel.Map);
        c.SelectMap(MapCatalog.Bay);
        Assert.That(c.State.Mode, Is.EqualTo(FishingMode.Pole));
        Assert.That(c.CurrentMap.Shore.Contains(c.State.Spot!.Value), Is.True, "新地图上按新图的岸区安排");
        c.ClosePanel();
        Assert.That(c.State.Mode, Is.EqualTo(FishingMode.Pole));
    }

    [Test(Description = "B0-26 CONTENT-02：选当前地图不重新安排，玩家选过的位置保留")]
    public void Selecting_current_map_keeps_spot()
    {
        var c = NewController();
        Assert.That(c.ClickScene(new ScenePoint(1010, 448)), Is.EqualTo(PlaceResult.Placed));
        Assert.That(c.SelectMap(MapCatalog.Pond), Is.True);
        Assert.That(c.State.Spot, Is.EqualTo(new ScenePoint(1010, 448)));
    }

    [Test(Description = "B0-27 CONTENT-08：三张图可选的两种模式（Q35 起只有路亚、手竿）都能在岸区里安排到放得下的位置")]
    public void Every_map_and_mode_can_be_arranged()
    {
        var c = NewController();
        foreach (var map in c.Maps.All)
        {
            c.SelectMap(map.Id);
            foreach (var mode in FishingModeExtensions.Selectable)
            {
                c.SwitchMode(mode);
                var spot = c.State.Spot;
                Assert.That(spot, Is.Not.Null, $"{map.Id} {mode}");
                Assert.That(map.Shore.Contains(spot!.Value), Is.True, $"{map.Id} {mode}");
                Assert.That(new SpotPlanner().TryPlace(map, mode, spot.Value, System.Array.Empty<ScenePoint>()),
                    Is.EqualTo(PlaceResult.Placed), $"{map.Id} {mode}");
            }
        }
    }

    [Test(Description = "B0-32 TECH-15：收起、恢复、静音都不改模式、地图、落点")]
    public void Collapse_and_mute_keep_play_state()
    {
        var c = NewController();
        c.SwitchMode(FishingMode.Pole);
        c.SelectMap(MapCatalog.Stream);
        var spot = c.State.Spot;
        c.Collapse();
        c.SetMute(false);
        c.Restore();
        c.SetMute(true);
        Assert.That(c.State.Mode, Is.EqualTo(FishingMode.Pole));
        Assert.That(c.State.MapId, Is.EqualTo(MapCatalog.Stream));
        Assert.That(c.State.Spot, Is.EqualTo(spot));
    }

    [Test(Description = "B0-34：关闭再打开回到原位置，收起状态清掉，模式地图不变")]
    public void Close_and_reopen()
    {
        var c = NewController();
        c.MoveWindow(200, 100);
        c.SwitchMode(FishingMode.Pole);
        c.TogglePanel(Panel.Basket);
        c.Collapse();
        c.Close();
        Assert.That(c.State.Closed, Is.True);
        Assert.That(c.State.Panel, Is.EqualTo(Panel.None));
        c.Reopen();
        Assert.That(c.State.Closed, Is.False);
        Assert.That(c.State.Collapsed, Is.False);
        Assert.That(c.State.Window, Is.EqualTo(new WindowPosition(200, 100)));
        Assert.That(c.State.Mode, Is.EqualTo(FishingMode.Pole));
    }

    [Test(Description = "B0-41 05 §6：数字模式名、负坐标、非数落点都回落")]
    public void More_bad_prefs_fall_back()
    {
        var prefs = new PetPrefs { WindowX = -0.2, WindowY = 0.5, Mode = "7", HasSpot = true, SpotX = double.PositiveInfinity, SpotY = 565 };
        var c = PetController.FromPrefs(new DesktopLayout(), MapCatalog.Create(), prefs);
        Assert.That(c.State.Window, Is.EqualTo(new DesktopLayout().DefaultPosition));
        Assert.That(c.State.Mode, Is.EqualTo(FishingMode.Lure));
        Assert.That(c.State.Spot, Is.Not.Null);
        Assert.That(c.CurrentMap.Shore.Contains(c.State.Spot!.Value), Is.True);

        // 数字模式名回落路亚，但存档里的落点仍有效就沿用，不当成旧摸鱼档重新安排
        var numeric = PetController.FromPrefs(new DesktopLayout(), MapCatalog.Create(), new PetPrefs { Mode = "7", HasSpot = true, SpotX = 570, SpotY = 449 });
        Assert.That((numeric.State.Mode, numeric.State.Spot), Is.EqualTo((FishingMode.Lure, (ScenePoint?)new ScenePoint(570, 449))));

        var none = PetController.FromPrefs(new DesktopLayout(), MapCatalog.Create(), null);
        Assert.That(none.State.Settings.Passthrough, Is.True);
        Assert.That(none.State.Window, Is.EqualTo(new DesktopLayout().DefaultPosition));
    }

    [Test(Description = "B0-43：首次打开、空存档都在工作区右下角留 24 边距（1920×1080 下 (1416,738)），其余取默认")]
    public void Defaults_for_new_and_empty_prefs()
    {
        Assert.That(new DesktopLayout().DefaultPosition, Is.EqualTo(new WindowPosition(1416, 738)));
        Assert.That(new DesktopLayout(1280, 720).DefaultPosition, Is.EqualTo(new WindowPosition(1280 - 320 - 24, 720 - 48 - 180 - 24)));
        foreach (var c in new[] { NewController(), PetController.FromPrefs(new DesktopLayout(), MapCatalog.Create(), new PetPrefs()) })
        {
            Assert.That(c.State.Window, Is.EqualTo(new WindowPosition(1416, 738)));
            Assert.That(c.State.Settings.Passthrough, Is.True);
            Assert.That(c.State.Settings.Mute, Is.True);
            Assert.That(c.State.Mode, Is.EqualTo(FishingMode.Lure));
            Assert.That(c.State.MapId, Is.EqualTo(MapCatalog.Pond));
            Assert.That(c.State.Collapsed, Is.False);
            Assert.That(c.State.Closed, Is.False);
            AssertPondDefault(c.State.Spot);
        }
    }

    [Test(Description = "B0-44：落点、窗口位置要两个分量都相同才算同一位置（各条\"位置不变\"断言靠它）")]
    public void Positions_compare_both_components()
    {
        Assert.That(new ScenePoint(1, 2), Is.EqualTo(new ScenePoint(1, 2)));
        Assert.That(new ScenePoint(1, 2), Is.Not.EqualTo(new ScenePoint(1, 3)));
        Assert.That(new ScenePoint(1, 2), Is.Not.EqualTo(new ScenePoint(0, 2)));
        Assert.That(new WindowPosition(1, 2), Is.EqualTo(new WindowPosition(1, 2)));
        Assert.That(new WindowPosition(1, 2), Is.Not.EqualTo(new WindowPosition(1, 3)));
        Assert.That(new WindowPosition(1, 2), Is.Not.EqualTo(new WindowPosition(0, 2)));
    }

    [Test(Description = "B0-33 B0 Q1 假设：头像直径为小窗高的 1/4，放在小窗左下角色处")]
    public void Avatar_size_and_position()
    {
        var layout = new DesktopLayout();
        Assert.That(layout.AvatarSize, Is.EqualTo(67.5).Within(1e-9));
        var a = layout.AvatarPosition(new WindowPosition(300, 300));
        Assert.That(a.X, Is.EqualTo(300 + 480 * 0.06).Within(1e-9));
        Assert.That(a.Y, Is.EqualTo(300 + 270 - 67.5 - 270 * 0.18).Within(1e-9));
    }

    [Test(Description = "B0-18：矩形只贴住边不算相交，四个方向都一样")]
    public void Touching_rects_do_not_intersect()
    {
        var r = new SceneRect(100, 100, 200, 200);
        Assert.That(r.Intersects(new SceneRect(200, 120, 300, 180)), Is.False, "右");
        Assert.That(r.Intersects(new SceneRect(0, 120, 100, 180)), Is.False, "左");
        Assert.That(r.Intersects(new SceneRect(120, 200, 180, 300)), Is.False, "下");
        Assert.That(r.Intersects(new SceneRect(120, 0, 180, 100)), Is.False, "上");
        Assert.That(r.Intersects(new SceneRect(199, 199, 300, 300)), Is.True, "压进 1");
    }

    [Test(Description = "B0-15 SPACE-01：自动安排从地图锚点开始（B13 起三图岸边锚点 x 350，取那条竖线穿过岸区一段的中点）；摸鱼不安排")]
    public void Arrange_starts_at_anchor()
    {
        var c = NewController();
        AssertPondDefault(c.State.Spot);
        Assert.That(c.CurrentMap.ShoreAnchorX, Is.EqualTo(350));
        var span = c.CurrentMap.Shore.VerticalSpan(350)!.Value;
        Assert.That(c.State.Spot!.Value.Y, Is.EqualTo((span.Top + span.Bottom) / 2));
        Assert.That(new SpotPlanner().Arrange(c.CurrentMap, FishingMode.Wade, System.Array.Empty<ScenePoint>()), Is.Null, "Q35：浅水不站人");
    }

    /// <summary>矩形岸区 x 40—1560、y 540—590（中线 565），锚点可调。</summary>
    private static MapDef OpenShore(string id, double anchorX) =>
        MapDef.InCanvas(id, id, new[] { new ScenePoint(40, 540), new ScenePoint(1560, 540), new ScenePoint(1560, 590), new ScenePoint(40, 590) },
            new[] { new ScenePoint(40, 650), new ScenePoint(1560, 650), new ScenePoint(1560, 760), new ScenePoint(40, 760) }, anchorX);

    [Test(Description = "B0-45 09 §4.2：锚点放不下时按 20 一步左右交替找；右边先挡住就往左找到最近的点")]
    public void Arrange_searches_left_when_right_is_blocked()
    {
        var map = OpenShore("m", 800);
        // 有人站在 (960,565)：右边要到 1140 才放得下，左边 780 就放得下
        Assert.That(new SpotPlanner().Arrange(map, FishingMode.Lure, new[] { new ScenePoint(960, 565) }), Is.EqualTo(new ScenePoint(780, 565)));
        // 有人正好站在锚点：左右同一步都放得下时先取右边
        Assert.That(new SpotPlanner().Arrange(map, FishingMode.Lure, new[] { new ScenePoint(800, 565) }), Is.EqualTo(new ScenePoint(980, 565)));
    }

    [TestCase(2000, 1540, Description = "B0-45 锚点在区域右外：先拉回右端 1560，右端那条竖线不算穿过岸区，往左一步 1540")]
    [TestCase(-500, 40, Description = "B0-45 锚点在区域左外：先拉回左端 40，就在那里")]
    public void Arrange_clamps_anchor_into_area(double anchorX, double expectedX)
    {
        var map = OpenShore("m", anchorX);
        Assert.That(new SpotPlanner().Arrange(map, FishingMode.Lure, System.Array.Empty<ScenePoint>()), Is.EqualTo(new ScenePoint(expectedX, 565)));
    }

    [Test(Description = "B0-45 一直找到区域另一头：锚点在右端 1560，220—1480 每隔 180 一人，只剩最左端 40（往左第 76 步）")]
    public void Arrange_searches_the_whole_width()
    {
        var map = OpenShore("m", 1560);
        var crowd = Enumerable.Range(0, 8).Select(i => new ScenePoint(220 + i * 180, 565)).ToArray();
        Assert.That(new SpotPlanner().Arrange(map, FishingMode.Lure, crowd), Is.EqualTo(new ScenePoint(40, 565)));
        Assert.That(new SpotPlanner().Arrange(map, FishingMode.Lure, crowd.Append(new ScenePoint(40, 565))), Is.Null, "最左端也有人：岸区只有 50 高，前后也错不开，安排失败");
    }

    [Test(Description = "B0-24 09 §4.2：切到别的地图时旧落点不沿用，按新图重新安排")]
    public void Changing_map_rearranges_even_if_old_spot_would_fit()
    {
        var c = NewController();
        Assert.That(c.ClickScene(new ScenePoint(790, 435)), Is.EqualTo(PlaceResult.Placed));
        Assert.That(c.Maps.Find(MapCatalog.Stream)!.Shore.Contains(new ScenePoint(790, 435)), Is.True, "前置：这点在地图二也有效");
        c.SelectMap(MapCatalog.Stream);
        Assert.That(c.State.Spot!.Value.X, Is.EqualTo(350));
        Assert.That(c.State.Spot!.Value.Y, Is.EqualTo(489.5982).Within(0.001));
    }

    [Test(Description = "B0-24 CONTENT-10：切图后选位、安排都用新地图自己的区域（这里用形状差得很远的两张图）")]
    public void Changing_map_uses_new_map_areas()
    {
        var a = OpenShore("a", 330);
        var b = MapDef.InCanvas("b", "b", new[] { new ScenePoint(200, 300), new ScenePoint(1400, 300), new ScenePoint(1400, 350), new ScenePoint(200, 350) },
            new[] { new ScenePoint(200, 400), new ScenePoint(1400, 400), new ScenePoint(1400, 500), new ScenePoint(200, 500) }, 700);
        var c = new PetController(new DesktopLayout(), new MapCatalog(new[] { a, b }));
        c.SelectMap("b");
        Assert.That(c.State.Spot, Is.EqualTo(new ScenePoint(700, 325)));
        Assert.That(c.ClickScene(new ScenePoint(1000, 325)), Is.EqualTo(PlaceResult.Placed), "y 325 只在 b 的岸边里");
        Assert.That(c.ClickScene(new ScenePoint(1000, 565)), Is.EqualTo(PlaceResult.NotInArea), "a 的岸边不再算");
    }

    [Test(Description = "B0-41 05 §6：窗口坐标正好为 0 有效；无穷大回落；没有落点标记时不用存档里的坐标")]
    public void Prefs_edge_values()
    {
        var layout = new DesktopLayout();
        var maps = MapCatalog.Create();
        Assert.That(PetController.FromPrefs(layout, maps, new PetPrefs { WindowX = 0, WindowY = 0 }).State.Window, Is.EqualTo(new WindowPosition(0, 0)));
        Assert.That(PetController.FromPrefs(layout, maps, new PetPrefs { WindowX = double.PositiveInfinity, WindowY = 0.5 }).State.Window, Is.EqualTo(layout.DefaultPosition));
        Assert.That(PetController.FromPrefs(layout, maps, new PetPrefs { WindowX = 0.5, WindowY = double.PositiveInfinity }).State.Window, Is.EqualTo(layout.DefaultPosition));
        var noSpot = PetController.FromPrefs(layout, maps, new PetPrefs { HasSpot = false, SpotX = 570, SpotY = 449 });
        AssertPondDefault(noSpot.State.Spot);
    }
}
