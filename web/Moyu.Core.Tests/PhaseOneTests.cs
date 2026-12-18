using Moyu.Core.Desktop;
using Moyu.Core.Engine;
using Moyu.Core.Scene;
using Moyu.Core.State;

namespace Moyu.Core.Tests;

/// <summary>第一阶段（06 §4）可在内核层判定的验收：窗口、面板、模式、地图与选位。</summary>
public class PhaseOneTests
{
    private static PetController NewController() =>
        new PetController(new DesktopLayout(), MapCatalog.Create());

    [Test(Description = "B0-01 UI-01：1920×1080 时小窗 480×270，16:9")]
    public void Window_is_quarter_size_16_9()
    {
        var layout = new DesktopLayout();
        Assert.That(layout.WindowWidth, Is.EqualTo(480));
        Assert.That(layout.WindowHeight, Is.EqualTo(270));
        Assert.That(layout.WindowWidth / layout.WindowHeight, Is.EqualTo(16.0 / 9).Within(1e-9));
    }

    [Test(Description = "B0-03 UI-01/TECH-09：可放在工作区任意位置，拖出去会被夹回，整窗可见")]
    public void Window_position_is_clamped_into_work_area()
    {
        var c = NewController();
        Assert.That(c.MoveWindow(100, 200), Is.EqualTo(new WindowPosition(100, 200)));
        var p = c.MoveWindow(5000, 5000);
        Assert.That(p.X, Is.EqualTo(1920 - 480));
        Assert.That(p.Y, Is.EqualTo(1080 - 48 - 270));
        Assert.That(c.MoveWindow(-50, -50), Is.EqualTo(new WindowPosition(0, 0)));
    }

    [Test(Description = "B0-09 UI-03：拖动只移动窗口，不改模式、地图、落点")]
    public void Dragging_window_keeps_mode_map_and_spot()
    {
        var c = NewController();
        c.SwitchMode(FishingMode.Pole);
        c.SelectMap(MapCatalog.Stream);
        var spot = c.State.Spot;
        c.MoveWindow(10, 10);
        Assert.That(c.State.Mode, Is.EqualTo(FishingMode.Pole));
        Assert.That(c.State.MapId, Is.EqualTo(MapCatalog.Stream));
        Assert.That(c.State.Spot, Is.EqualTo(spot));
    }

    [Test(Description = "B0-29 01 §2：同一时刻只开一个面板，打开另一个替换，再点同一个关闭")]
    public void Panels_replace_each_other()
    {
        var c = NewController();
        c.TogglePanel(Panel.Basket);
        c.TogglePanel(Panel.Settings);
        Assert.That(c.State.Panel, Is.EqualTo(Panel.Settings));
        c.TogglePanel(Panel.Settings);
        Assert.That(c.State.Panel, Is.EqualTo(Panel.None));
    }

    [Test(Description = "B0-32 UI-09：收起关掉面板、保持窗口位置，恢复后回原处")]
    public void Collapse_and_restore_keep_position()
    {
        var c = NewController();
        c.MoveWindow(300, 300);
        c.TogglePanel(Panel.Records);
        c.Collapse();
        Assert.That(c.State.Collapsed, Is.True);
        Assert.That(c.State.Panel, Is.EqualTo(Panel.None));
        c.Restore();
        Assert.That(c.State.Collapsed, Is.False);
        Assert.That(c.State.Window, Is.EqualTo(new WindowPosition(300, 300)));
    }

    [Test(Description = "B0-33 收起后拖头像：恢复时小窗跟着头像走")]
    public void Dragging_avatar_moves_window()
    {
        var c = NewController();
        c.MoveWindow(300, 300);
        var avatar = c.AvatarPosition;
        c.MoveAvatar(avatar.X + 100, avatar.Y - 50);
        Assert.That(c.State.Window.X, Is.EqualTo(400).Within(1e-9));
        Assert.That(c.State.Window.Y, Is.EqualTo(250).Within(1e-9));
    }

    [Test(Description = "B0-15 SPACE-01：一进来就被自动安排在当前模式的区域里")]
    public void Spot_is_arranged_on_start()
    {
        var c = NewController();
        Assert.That(c.State.Spot, Is.Not.Null);
        Assert.That(c.CurrentMap.Shore.Contains(c.State.Spot!.Value), Is.True);
    }

    [Test(Description = "B0-22 09 §2/CONTENT-07：路亚↔手竿同在岸边则不动；B13 起切摸鱼被拒（Q35），模式和位置都不变")]
    public void Switching_mode_moves_between_shore_and_shallow()
    {
        var c = NewController();
        // 先换到玩家自己选的点：若用自动安排的默认点，"没动"和"被重排回同一点"分不出来
        Assert.That(c.ClickScene(new ScenePoint(570, 449)), Is.EqualTo(PlaceResult.Placed));
        c.TogglePanel(Panel.ModeMenu);
        var shoreSpot = c.State.Spot;
        c.SwitchMode(FishingMode.Pole);
        Assert.That(c.State.Mode, Is.EqualTo(FishingMode.Pole));
        Assert.That(c.State.Spot, Is.EqualTo(shoreSpot));
        Assert.That(c.State.Panel, Is.EqualTo(Panel.None));
        Assert.That(c.SwitchMode(FishingMode.Wade), Is.False);
        Assert.That((c.State.Mode, c.State.Spot), Is.EqualTo((FishingMode.Pole, shoreSpot)));
        Assert.That(c.CurrentMap.Shallow.Contains(c.State.Spot!.Value), Is.False);
    }

    [Test(Description = "B0-16 SPACE-02/UI-13：单击岸区内的任意点就换到那里（含小数坐标）")]
    public void Click_in_area_places_exactly_there()
    {
        var c = NewController();
        foreach (var (x, y) in new[] { (400.0, 470.0), (613.0, 440.5), (877.5, 431.25), (1200.0, 480.0) })
        {
            var target = new ScenePoint(x, y);
            Assert.That(c.ClickScene(target), Is.EqualTo(PlaceResult.Placed));
            Assert.That(c.State.Spot, Is.EqualTo(target));
        }
    }

    [Test(Description = "B0-17 DEC-14：放不下保留原位，不改投到别处（B13 起没有装饰禁入、只看脚点，单人点岸区里总放得下；放不下只来自别人的占地框）")]
    public void No_room_keeps_previous_spot()
    {
        var room = Rooms.Room.Create(MapCatalog.Create(), Rooms.RoomKind.Simulated, new Rooms.RoomMember("me", "我", true, false, FishingMode.Lure), MapCatalog.Pond, new ScenePoint(1200, 480));
        room.Add(new Rooms.RoomMember("a", "a", false, true, FishingMode.Lure));
        var friend = room.Find("a")!.Spot!.Value;
        Assert.That(room.Place("me", new ScenePoint(friend.X + 100, friend.Y)).Place, Is.EqualTo(PlaceResult.NoRoom), "压到好友");
        Assert.That(room.Place("me", friend).Place, Is.EqualTo(PlaceResult.NoRoom), "正好是好友的位置");
        Assert.That(room.Find("me")!.Spot, Is.EqualTo(new ScenePoint(1200, 480)));
    }

    [Test(Description = "B0-19 不在岸区：天空、点浅水都不算选位")]
    public void Click_outside_mode_area_is_ignored()
    {
        var c = NewController();
        var before = c.State.Spot;
        Assert.That(c.ClickScene(new ScenePoint(800, 200)), Is.EqualTo(PlaceResult.NotInArea));
        Assert.That(c.ClickScene(new ScenePoint(800, 580)), Is.EqualTo(PlaceResult.NotInArea));
        Assert.That(c.CurrentMap.Shallow.Contains(new ScenePoint(800, 580)), Is.True, "前置：(800,580) 在浅水里");
        Assert.That(c.State.Spot, Is.EqualTo(before));
        Assert.That(c.SwitchMode(FishingMode.Wade), Is.False);
        Assert.That(c.ClickScene(new ScenePoint(800, 580)), Is.EqualTo(PlaceResult.NotInArea), "Q35：浅水不再站人");
        Assert.That(c.State.Spot, Is.EqualTo(before));
    }

    [Test(Description = "B0-20 SPACE-04：允许紧挨，但两个占地框不能重叠")]
    public void Neighbours_may_stand_close_but_not_overlap()
    {
        var map = MapCatalog.Create().Default;
        var planner = new SpotPlanner();
        var friend = new ScenePoint(570, 449);
        Assert.That(planner.TryPlace(map, FishingMode.Lure, new ScenePoint(570 + SpotPlanner.FootprintWidth, 449), new[] { friend }),
            Is.EqualTo(PlaceResult.Placed));
        Assert.That(planner.TryPlace(map, FishingMode.Lure, new ScenePoint(620, 449), new[] { friend }),
            Is.EqualTo(PlaceResult.NoRoom));
        var first = planner.Arrange(map, FishingMode.Lure, System.Array.Empty<ScenePoint>())!.Value;
        var arranged = planner.Arrange(map, FishingMode.Lure, new[] { first });
        Assert.That(arranged, Is.Not.Null);
        Assert.That(SpotPlanner.Footprint(arranged!.Value).Intersects(SpotPlanner.Footprint(first)), Is.False);
    }

    [Test(Description = "B0-26 CONTENT-02/TECH-14：地图三选一；不认识的地图不切")]
    public void Map_selection()
    {
        var c = NewController();
        Assert.That(c.SelectMap(MapCatalog.Bay), Is.True);
        Assert.That(c.State.MapId, Is.EqualTo(MapCatalog.Bay));
        Assert.That(c.SelectMap("nope"), Is.False);
        Assert.That(c.State.MapId, Is.EqualTo(MapCatalog.Bay));
        Assert.That(c.State.Spot, Is.Not.Null);
    }

    [Test(Description = "B0-39 UI-11/TECH-06：穿透默认开、静音默认开；设置可保存恢复")]
    public void Prefs_round_trip()
    {
        var c = NewController();
        Assert.That(c.State.Settings.Passthrough, Is.True);
        Assert.That(c.State.Settings.Mute, Is.True);
        c.SetPassthrough(false);
        c.SwitchMode(FishingMode.Pole);
        c.SelectMap(MapCatalog.Stream);
        Assert.That(c.ClickScene(new ScenePoint(700, 452.5)), Is.EqualTo(PlaceResult.Placed));
        c.MoveWindow(123, 456);
        c.Collapse();

        var back = PetController.FromPrefs(new DesktopLayout(), MapCatalog.Create(), c.ToPrefs());
        Assert.That(back.State.Settings.Passthrough, Is.False);
        Assert.That(back.State.Mode, Is.EqualTo(FishingMode.Pole));
        Assert.That(back.State.MapId, Is.EqualTo(MapCatalog.Stream));
        Assert.That(back.State.Spot, Is.EqualTo(new ScenePoint(700, 452.5)));
        Assert.That(back.State.Window.X, Is.EqualTo(123).Within(1e-9));
        Assert.That(back.State.Window.Y, Is.EqualTo(456).Within(1e-9));
        Assert.That(back.State.Collapsed, Is.True);
    }

    [Test(Description = "B0-41 05 §6：坏设置逐项回落，窗口能找回")]
    public void Bad_prefs_fall_back()
    {
        var prefs = new PetPrefs { WindowX = 3.5, WindowY = double.NaN, Mode = "Boat", MapId = "gone", HasSpot = true, SpotX = 140, SpotY = 570 };
        var c = PetController.FromPrefs(new DesktopLayout(), MapCatalog.Create(), prefs);
        Assert.That(c.State.Window, Is.EqualTo(new DesktopLayout().DefaultPosition));
        Assert.That(c.State.Mode, Is.EqualTo(FishingMode.Lure));
        Assert.That(c.State.MapId, Is.EqualTo(MapCatalog.Pond));
        Assert.That(c.State.Spot, Is.Not.EqualTo(new ScenePoint(140, 570)), "不在岸区的旧落点要重新安排");
        Assert.That(c.CurrentMap.Shore.Contains(c.State.Spot!.Value), Is.True);

        var far = PetController.FromPrefs(new DesktopLayout(), MapCatalog.Create(), new PetPrefs { WindowX = 0.99, WindowY = 0.99 });
        Assert.That(far.State.Window, Is.EqualTo(new WindowPosition(1920 - 480, 1080 - 48 - 270)));
    }
}
