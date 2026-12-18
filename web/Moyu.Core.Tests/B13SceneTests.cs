using System.Text.Json;
using Moyu.Core.Desktop;
using Moyu.Core.Engine;
using Moyu.Core.Play;
using Moyu.Core.Rooms;
using Moyu.Core.Scene;
using Moyu.Core.State;

namespace Moyu.Core.Tests;

/// <summary>
/// B13 用例表（doc/测试用例/B13 场景与鱼类美术.md）里内核的区域与选位：三张图的岸区、浅水多边形（Q36 选 A），
/// 归一化坐标换画布坐标（02 §2.2），选位、自动安排、旧落点、落漂点。
/// </summary>
public class B13SceneTests
{
    private static readonly MapCatalog Maps = MapCatalog.Create();
    private static readonly SpotPlanner Planner = new();
    private static readonly ScenePoint[] None = Array.Empty<ScenePoint>();
    private static readonly FishingMode[] ShoreModes = { FishingMode.Lure, FishingMode.Pole };

    /// <summary>仓库根目录：从测试输出目录往上找到 doc/策划案。</summary>
    internal static string RepoRoot()
    {
        var dir = new DirectoryInfo(TestContext.CurrentContext.TestDirectory);
        while (dir != null && !Directory.Exists(Path.Combine(dir.FullName, "doc", "策划案"))) dir = dir.Parent;
        return dir?.FullName ?? throw new DirectoryNotFoundException("找不到仓库根目录");
    }

    private static JsonElement ReadJson(params string[] parts)
    {
        var path = Path.Combine(new[] { RepoRoot() }.Concat(parts).ToArray());
        return JsonDocument.Parse(File.ReadAllText(path)).RootElement;
    }

    private static JsonElement Layouts() => ReadJson("doc", "策划案", "场景与鱼类美术接入 v0.1", "assets", "map-layouts.json");

    /// <summary>Q36 五人岸钓样例里每张图的 5 个脚点。</summary>
    internal static Dictionary<string, ScenePoint[]> SampleFeet() =>
        ReadJson("doc", "策划案", "同图房间 v0.1", "assets", "Q36 五人岸钓样例.json").GetProperty("maps").EnumerateArray()
            .ToDictionary(m => m.GetProperty("id").GetString()!,
                m => m.GetProperty("example_feet").EnumerateArray().Select(p => new ScenePoint(p[0].GetDouble(), p[1].GetDouble())).ToArray());

    private static PetController On(string mapId, FishingMode mode)
    {
        var c = new PetController(new DesktopLayout(), Maps, new GameState { MapId = mapId, Mode = mode, Window = new DesktopLayout().DefaultPosition });
        Assert.That((c.State.MapId, c.State.Mode), Is.EqualTo((mapId, mode)));
        return c;
    }

    /// <summary>多边形第 i 条边（顶点 i 到 i+1）的中点和朝里的单位法线：按顶点绕向（鞋带公式的符号）定哪边是里。</summary>
    private static (ScenePoint Mid, double Nx, double Ny) EdgeInward(ScenePolygon poly, int i)
    {
        var pts = poly.Points;
        double twiceArea = 0;
        for (int k = 0; k < pts.Count; k++)
        {
            var p = pts[k];
            var q = pts[(k + 1) % pts.Count];
            twiceArea += p.X * q.Y - q.X * p.Y;
        }
        var a = pts[i];
        var b = pts[(i + 1) % pts.Count];
        double dx = b.X - a.X, dy = b.Y - a.Y, len = Math.Sqrt(dx * dx + dy * dy);
        double sign = twiceArea > 0 ? 1 : -1;
        return (new ScenePoint((a.X + b.X) / 2, (a.Y + b.Y) / 2), -dy / len * sign, dx / len * sign);
    }

    // ---- 坐标变换与区域数据 ----

    [Test(Description = "B13-01 归一化坐标换画布坐标：map1 (0.21232, 0.56323)→(340.23, 506.91)，map2 (0.21232, 0.58023)→(339.96, 522.21)；(0,0)、(1,1) 是图的两角")]
    public void Normalized_to_canvas()
    {
        var m1 = Maps.Find(MapCatalog.Pond)!;
        var m2 = Maps.Find(MapCatalog.Stream)!;
        var p1 = m1.ToCanvas(0.21232, 0.56323);
        var p2 = m2.ToCanvas(0.21232, 0.58023);
        Assert.That(p1.X, Is.EqualTo(340.23).Within(0.01));
        Assert.That(p1.Y, Is.EqualTo(506.91).Within(0.01));
        Assert.That(p2.X, Is.EqualTo(339.96).Within(0.01));
        Assert.That(p2.Y, Is.EqualTo(522.21).Within(0.01));
        Assert.That(m1.ToCanvas(0, 0).X, Is.EqualTo(0.90).Within(0.01));
        Assert.That(m1.ToCanvas(0, 0).Y, Is.EqualTo(0).Within(1e-9));
        Assert.That(m2.ToCanvas(0, 0).X, Is.EqualTo(0.43).Within(0.01));
        Assert.That(m1.ToCanvas(1, 1).X, Is.EqualTo(1599.10).Within(0.01));
        Assert.That(m1.ToCanvas(1, 1).Y, Is.EqualTo(900).Within(1e-9));
        Assert.That(m2.ToCanvas(1, 1).X, Is.EqualTo(1599.57).Within(0.01));
        Assert.That(SceneCanvas.FitScale(1671, 941), Is.EqualTo(0.956429).Within(1e-6));
        Assert.That(SceneCanvas.FitScale(1672, 941), Is.EqualTo(0.956429).Within(1e-6));
        // 原画在画布上的摆放矩形（B13-20 的预期也按这个）：map1 x 0.90、y 0、宽 1598.19、高 900
        var r = m1.ImageRect;
        Assert.That(r.Left, Is.EqualTo(0.90).Within(0.01));
        Assert.That(r.Top, Is.EqualTo(0).Within(1e-9));
        Assert.That(r.Right - r.Left, Is.EqualTo(1598.19).Within(0.01));
        Assert.That(r.Bottom - r.Top, Is.EqualTo(900).Within(1e-9));
    }

    [TestCase(3200, 900, 0.5, 0, 225, 1600, 675, Description = "B13-01 宽图：按宽缩放、上下各留 225")]
    [TestCase(900, 1800, 0.5, 575, 0, 1025, 900, Description = "B13-01 高图：按高缩放、左右各留 575")]
    [TestCase(1600, 900, 1, 0, 0, 1600, 900, Description = "B13-01 正好 1600×900：不缩放、不留边")]
    public void Fit_scale_letterboxes(double iw, double ih, double s, double left, double top, double right, double bottom)
    {
        Assert.That(SceneCanvas.FitScale(iw, ih), Is.EqualTo(s).Within(1e-12));
        var a = SceneCanvas.FromImage(iw, ih, 0, 0);
        var b = SceneCanvas.FromImage(iw, ih, 1, 1);
        Assert.That(new[] { a.X, a.Y, b.X, b.Y }, Is.EqualTo(new[] { left, top, right, bottom }).Within(1e-9));
        var mid = SceneCanvas.FromImage(iw, ih, 0.25, 0.75);
        Assert.That(mid.X, Is.EqualTo(left + 0.25 * (right - left)).Within(1e-9));
        Assert.That(mid.Y, Is.EqualTo(top + 0.75 * (bottom - top)).Within(1e-9));
    }

    [Test(Description = "B13-02 三图区域和交付的 map-layouts.json 逐点一致：顶点数岸 12/11/12、浅水 13/12/13，每点按 B13-01 换算；三图两两不同")]
    public void Zones_match_the_delivered_layouts()
    {
        var json = Layouts().GetProperty("maps").EnumerateArray().ToList();
        Assert.That(json.Select(m => m.GetProperty("id").GetString()), Is.EqualTo(Maps.All.Select(m => m.Id)));
        Assert.That(Maps.All.Select(m => (m.Shore.Points.Count, m.Shallow.Points.Count)), Is.EqualTo(new[] { (12, 13), (11, 12), (12, 13) }));
        Assert.That(Maps.All.Select(m => m.PlaceholderName), Is.EqualTo(new[] { "地图一", "地图二", "地图三" }));
        foreach (var j in json)
        {
            var map = Maps.Find(j.GetProperty("id").GetString())!;
            double iw = j.GetProperty("imageSize")[0].GetDouble(), ih = j.GetProperty("imageSize")[1].GetDouble();
            Assert.That((map.ImageWidth, map.ImageHeight), Is.EqualTo((iw, ih)), map.Id);
            double s = Math.Min(1600 / iw, 900 / ih);
            foreach (var (zone, uv, poly) in new[] { ("shore", map.ShoreUv, map.Shore), ("shallow", map.ShallowUv, map.Shallow) })
            {
                var pts = j.GetProperty("zones").GetProperty(zone).EnumerateArray().Select(p => (U: p[0].GetDouble(), V: p[1].GetDouble())).ToList();
                Assert.That(uv.Select(p => (p.X, p.Y)), Is.EqualTo(pts.Select(p => (p.U, p.V))), $"{map.Id} {zone} 归一化顶点");
                Assert.That(poly.Points, Has.Count.EqualTo(pts.Count));
                for (int i = 0; i < pts.Count; i++)
                {
                    Assert.That(poly.Points[i].X, Is.EqualTo((1600 - iw * s) / 2 + pts[i].U * iw * s).Within(1e-9), $"{map.Id} {zone} #{i} x");
                    Assert.That(poly.Points[i].Y, Is.EqualTo((900 - ih * s) / 2 + pts[i].V * ih * s).Within(1e-9), $"{map.Id} {zone} #{i} y");
                }
            }
        }
        var shores = Maps.All.Select(m => string.Join(";", m.Shore.Points)).ToList();
        Assert.That(shores.Distinct().Count(), Is.EqualTo(3), "三图岸区两两不同");
        Assert.That(Maps.All.Select(m => string.Join(";", m.Shallow.Points)).Distinct().Count(), Is.EqualTo(3), "三图浅水两两不同");
    }

    // ---- 选位 ----

    [Test(Description = "B13-03 岸钓选位：三图各 5 个样例脚点（Q36），路亚、手竿在空图上都放得下，落点等于点击处")]
    public void Sample_feet_can_be_placed()
    {
        var feet = SampleFeet();
        Assert.That(feet.Keys, Is.EquivalentTo(new[] { "map1", "map2", "map3" }));
        foreach (var (mapId, points) in feet)
        {
            Assert.That(points, Has.Length.EqualTo(5));
            foreach (var mode in ShoreModes)
                foreach (var p in points)
                {
                    var c = On(mapId, mode);
                    Assert.That(c.ClickScene(p), Is.EqualTo(PlaceResult.Placed), $"{mapId} {mode} {p}");
                    Assert.That(c.State.Spot, Is.EqualTo(p), $"{mapId} {mode} {p}");
                }
        }
    }

    [Test(Description = "B13-05 岸区外：天空 (800,100)、浅水多边形里的点、底栏 (800,850) 都是区域外，位置不变")]
    public void Outside_shore_is_not_a_placement()
    {
        foreach (var map in Maps.All)
            foreach (var mode in ShoreModes)
            {
                var c = On(map.Id, mode);
                Assert.That(c.ClickScene(new ScenePoint(570, 449)), Is.EqualTo(PlaceResult.Placed), "先站到不是默认安排的点上");
                var water = SpotPlanner.FloatPoint(map, new ScenePoint(570, 449));
                Assert.That(map.Shallow.Contains(water), Is.True, $"{map.Id} 浅水点 {water}");
                foreach (var p in new[] { new ScenePoint(800, 100), water, new ScenePoint(800, 850) })
                {
                    Assert.That(c.ClickScene(p), Is.EqualTo(PlaceResult.NotInArea), $"{map.Id} {mode} {p}");
                    Assert.That(c.State.Spot, Is.EqualTo(new ScenePoint(570, 449)), $"{map.Id} {mode} {p}");
                }
            }
    }

    private static IEnumerable<TestCaseData> EdgeCases()
    {
        foreach (var id in new[] { MapCatalog.Pond, MapCatalog.Stream, MapCatalog.Bay })
            foreach (var edge in new[] { 0, 5, 9 })
                yield return new TestCaseData(id, edge).SetDescription($"B13-06 {id} 第 {edge} 条边中点：往里 1 有效、往外 1 无效").SetName($"Shore_edge_off_by_one({id},{edge})");
    }

    [TestCaseSource(nameof(EdgeCases))]
    public void Shore_edge_off_by_one(string mapId, int edge)
    {
        var map = Maps.Find(mapId)!;
        var (mid, nx, ny) = EdgeInward(map.Shore, edge);
        var inside = new ScenePoint(mid.X + nx, mid.Y + ny);
        var outside = new ScenePoint(mid.X - nx, mid.Y - ny);
        foreach (var mode in ShoreModes)
        {
            Assert.That(Planner.TryPlace(map, mode, inside, None), Is.EqualTo(PlaceResult.Placed), $"{mode} 往里 {inside}");
            Assert.That(Planner.TryPlace(map, mode, outside, None), Is.EqualTo(PlaceResult.NotInArea), $"{mode} 往外 {outside}");
        }
    }

    [TestCase(MapCatalog.Pond, 733, 490, Description = "B13-07 map1 下沿凹进去的地方 (733,490)：在外接矩形里、不在岸区里，无效")]
    [TestCase(MapCatalog.Stream, 1200, 520, Description = "B13-07 map2 右下缺角 (1200,520)：在外接矩形里、不在岸区里，无效")]
    [TestCase(MapCatalog.Bay, 800, 390, Description = "B13-07 map3 月牙内弯 (800,390)：在外接矩形里、不在岸区里，无效")]
    public void Concave_corner_is_outside(string mapId, double x, double y)
    {
        var map = Maps.Find(mapId)!;
        var p = new ScenePoint(x, y);
        var b = map.Shore.Bounds;
        Assert.That(p.X > b.Left && p.X < b.Right && p.Y > b.Top && p.Y < b.Bottom, Is.True, "前置：点在外接矩形里");
        Assert.That(map.Shore.Contains(p), Is.False);
        var c = On(mapId, FishingMode.Lure);
        var before = c.State.Spot;
        Assert.That(c.ClickScene(p), Is.EqualTo(PlaceResult.NotInArea));
        Assert.That(c.State.Spot, Is.EqualTo(before));
    }

    [TestCase(749, 430, PlaceResult.NoRoom, Description = "B13-08 横向差 179、深度差 0：放不下")]
    [TestCase(750, 430, PlaceResult.Placed, Description = "B13-08 横向差 180、深度差 0：正好放得下")]
    [TestCase(391, 430, PlaceResult.NoRoom, Description = "B13-08 左边横向差 179：放不下")]
    [TestCase(390, 430, PlaceResult.Placed, Description = "B13-08 左边横向差 180：正好放得下")]
    [TestCase(570, 469, PlaceResult.NoRoom, Description = "B13-08 横向 0、深度差 39：放不下")]
    [TestCase(570, 470, PlaceResult.Placed, Description = "B13-08 横向 0、深度差 40：正好放得下")]
    public void Footprints_must_not_overlap(double x, double y, PlaceResult expected)
    {
        var map = Maps.Find(MapCatalog.Pond)!;
        var room = Room.Create(Maps, RoomKind.Simulated, new RoomMember("me", "我", true, false, FishingMode.Lure), MapCatalog.Pond, new ScenePoint(1200, 480));
        Assert.That(room.Add(new RoomMember("a", "a", false, true, FishingMode.Pole)), Is.EqualTo(RoomResult.Ok));
        Assert.That(room.Place("a", new ScenePoint(570, 430)).Place, Is.EqualTo(PlaceResult.Placed));
        var target = new ScenePoint(x, y);
        Assert.That(map.Shore.Contains(target), Is.True, "前置：点在岸区里");
        Assert.That(room.Place("me", target), Is.EqualTo((RoomResult.Ok, expected)));
        Assert.That(room.Find("me")!.Spot, Is.EqualTo(expected == PlaceResult.Placed ? target : new ScenePoint(1200, 480)), "放不下保留原位");
        Assert.That(room.Find("a")!.Spot, Is.EqualTo(new ScenePoint(570, 430)));
    }

    [Test(Description = "B13-17 只看脚点：离岸线 5 的内侧点，占地框有一部分伸出岸区，仍放得下")]
    public void Only_the_feet_must_be_inside()
    {
        foreach (var map in Maps.All)
        {
            var (mid, nx, ny) = EdgeInward(map.Shore, 0);
            var p = new ScenePoint(mid.X + 5 * nx, mid.Y + 5 * ny);
            var box = SpotPlanner.Footprint(p);
            var corners = new[] { new ScenePoint(box.Left, box.Top), new ScenePoint(box.Right, box.Top), new ScenePoint(box.Left, box.Bottom), new ScenePoint(box.Right, box.Bottom) };
            Assert.That(corners.Any(k => !map.Shore.Contains(k)), Is.True, $"{map.Id} 前置：占地框伸出岸区");
            var c = On(map.Id, FishingMode.Pole);
            Assert.That(c.ClickScene(p), Is.EqualTo(PlaceResult.Placed), map.Id);
            Assert.That(c.State.Spot, Is.EqualTo(p));
        }
    }

    // ---- 自动安排 ----

    private static IEnumerable<TestCaseData> FiveCombos()
    {
        var L = FishingMode.Lure;
        var P = FishingMode.Pole;
        var combos = new (string Name, FishingMode[] Modes)[]
        {
            ("全路亚", new[] { L, L, L, L, L }),
            ("全手竿", new[] { P, P, P, P, P }),
            ("3 路亚 2 手竿", new[] { L, P, L, P, L }),
        };
        foreach (var id in new[] { MapCatalog.Pond, MapCatalog.Stream, MapCatalog.Bay })
            foreach (var (name, modes) in combos)
                yield return new TestCaseData(id, modes).SetDescription($"B13-10 {id} 五人{name}：都排得下、在岸区里、占地框两两不相交、没人在浅水").SetName($"Five_are_arranged({id},{name})");
    }

    [TestCaseSource(nameof(FiveCombos))]
    public void Five_are_arranged(string mapId, FishingMode[] modes)
    {
        var room = Room.Create(Maps, RoomKind.Simulated, new RoomMember("m0", "m0", true, false, modes[0]), mapId, null);
        for (int i = 1; i < modes.Length; i++) Assert.That(room.Add(new RoomMember("m" + i, "m" + i, false, true, modes[i])), Is.EqualTo(RoomResult.Ok));
        Assert.That(room.Members, Has.Count.EqualTo(5));
        Assert.That(room.Members.Select(m => m.Mode), Is.EqualTo(modes));
        var map = room.Map;
        var spots = room.Members.Select(m => m.Spot!.Value).ToList();
        // 从锚点 350 起每隔一个占地框宽（180）并排
        Assert.That(spots.Select(s => s.X), Is.EqualTo(new[] { 350.0, 530, 710, 890, 1070 }));
        foreach (var s in spots)
        {
            Assert.That(map.Shore.Contains(s), Is.True, $"{s} 在岸区");
            Assert.That(map.Shallow.Contains(s), Is.False, $"{s} 不在浅水");
        }
        for (int i = 0; i < spots.Count; i++)
            for (int j = i + 1; j < spots.Count; j++)
                Assert.That(SpotPlanner.Footprint(spots[i]).Intersects(SpotPlanner.Footprint(spots[j])), Is.False, $"{spots[i]} 和 {spots[j]}");
    }

    /// <summary>只放得下 1 人的小岸区：宽 160（不到占地框宽）、高 40（不到占地框深），里面任两点的占地框都重叠。</summary>
    private static MapDef OneSeat() => MapDef.InCanvas("one", "one",
        new[] { new ScenePoint(700, 400), new ScenePoint(860, 400), new ScenePoint(860, 440), new ScenePoint(700, 440) },
        new[] { new ScenePoint(600, 600), new ScenePoint(1000, 600), new ScenePoint(1000, 700), new ScenePoint(600, 700) }, 780);

    [Test(Description = "B13-11 安排失败：小岸区已有 1 人，再安排一人返回失败（null），不放到区域外；房间里加入的人没有落点")]
    public void Arrange_fails_when_no_seat_is_left()
    {
        var map = OneSeat();
        Assert.That(Planner.Arrange(map, FishingMode.Lure, None), Is.EqualTo(new ScenePoint(780, 420)), "空着时放得下 1 人");
        Assert.That(Planner.Arrange(map, FishingMode.Lure, new[] { new ScenePoint(780, 420) }), Is.Null);
        Assert.That(Planner.Arrange(map, FishingMode.Pole, new[] { new ScenePoint(701, 401) }), Is.Null, "第一个人站在角上也一样");

        var room = Room.Create(new MapCatalog(new[] { map }), RoomKind.Simulated, new RoomMember("me", "我", true, false, FishingMode.Lure), "one", null);
        Assert.That(room.Find("me")!.Spot, Is.EqualTo(new ScenePoint(780, 420)));
        var late = new RoomMember("a", "a", false, true, FishingMode.Pole);
        Assert.That(room.Add(late), Is.EqualTo(RoomResult.Ok));
        Assert.That(late.Spot, Is.Null);
        Assert.That(room.Place("a", new ScenePoint(850, 430)).Place, Is.EqualTo(PlaceResult.NoRoom), "主动选位也放不下");
        Assert.That(late.Spot, Is.Null);
        // 位子空出来以后，没落点的人换模式时再安排一次（有落点的人换模式不动，见 B3-10）
        room.Remove("me");
        Assert.That(room.CompleteMigration()!.Id, Is.EqualTo("a"));
        Assert.That(late.Spot, Is.Null, "迁移不重排");
        Assert.That(room.SetMode("a", FishingMode.Lure), Is.EqualTo(RoomResult.Ok));
        Assert.That(late.Spot, Is.EqualTo(new ScenePoint(780, 420)));
    }

    [Test(Description = "B13-01 直接用画布坐标建的图：原画当 1600×900，归一化顶点是画布坐标除以 1600、900，换算回来不变")]
    public void Canvas_built_map_is_identity()
    {
        var map = OneSeat();
        Assert.That((map.ImageWidth, map.ImageHeight), Is.EqualTo((1600.0, 900.0)));
        Assert.That(map.ShoreUv.Select(p => (p.X, p.Y)), Is.EqualTo(new[] { (700 / 1600.0, 400 / 900.0), (860 / 1600.0, 400 / 900.0), (860 / 1600.0, 440 / 900.0), (700 / 1600.0, 440 / 900.0) }));
        Assert.That(map.ShallowUv[2], Is.EqualTo(new ScenePoint(1000 / 1600.0, 700 / 900.0)));
        Assert.That(map.ShallowUv, Has.Count.EqualTo(4));
        Assert.That(map.ToCanvas(0.5, 0.25), Is.EqualTo(new ScenePoint(800, 225)));
        var r = map.ImageRect;
        Assert.That((r.Left, r.Top, r.Right, r.Bottom), Is.EqualTo((0.0, 0.0, 1600.0, 900.0)));
        Assert.That(map.Shore.Points[1], Is.EqualTo(new ScenePoint(860, 400)));
        Assert.That(map.Shallow.Points[3], Is.EqualTo(new ScenePoint(600, 700)));
    }

    [Test(Description = "B13-10 拥挤时前后错开：中线一排都放不下时，在同一竖线上从中线往下、往上按 10 一步找，先找到的是锚点下方 40 处")]
    public void Arrange_staggers_when_the_middle_row_is_full()
    {
        var map = MapDef.InCanvas("band", "band",
            new[] { new ScenePoint(100, 500), new ScenePoint(500, 500), new ScenePoint(500, 600), new ScenePoint(100, 600) },
            new[] { new ScenePoint(100, 650), new ScenePoint(500, 650), new ScenePoint(500, 750), new ScenePoint(100, 750) }, 300);
        // 中线 y 550 上 x 100—500 都和这两人之一横向差不到 180
        var crowd = new[] { new ScenePoint(200, 550), new ScenePoint(380, 550) };
        Assert.That(Planner.Arrange(map, FishingMode.Lure, crowd), Is.EqualTo(new ScenePoint(300, 590)));
        Assert.That(Planner.Arrange(map, FishingMode.Lure, new[] { new ScenePoint(200, 550), new ScenePoint(380, 550), new ScenePoint(300, 590) }), Is.EqualTo(new ScenePoint(300, 510)), "下方也有人：往上错开");
        Assert.That(Planner.Arrange(map, FishingMode.Lure, new[] { new ScenePoint(300, 550) }), Is.EqualTo(new ScenePoint(480, 550)), "中线放得下就不错开");
        Assert.That(Planner.Arrange(map, FishingMode.Lure, new[] { new ScenePoint(200, 550), new ScenePoint(380, 550), new ScenePoint(300, 590), new ScenePoint(300, 510) }),
            Is.EqualTo(new ScenePoint(480, 590)), "锚点这条竖线上下都满：往右找到第一条放得下的竖线，仍先试中线、再往下错开");
        // 错开不压到岸区边线上：高 80 的岸区（中线 540）错开最多 30，差 40 的那一排正好在边线上，不试
        var thin = MapDef.InCanvas("thin", "thin",
            new[] { new ScenePoint(100, 500), new ScenePoint(500, 500), new ScenePoint(500, 580), new ScenePoint(100, 580) },
            new[] { new ScenePoint(100, 650), new ScenePoint(500, 650), new ScenePoint(500, 750), new ScenePoint(100, 750) }, 300);
        Assert.That(Planner.Arrange(thin, FishingMode.Lure, new[] { new ScenePoint(200, 540), new ScenePoint(380, 540) }), Is.Null);
    }

    // ---- 旧落点 ----

    private static readonly Dictionary<string, double> DefaultY = new()
    {
        [MapCatalog.Pond] = 478.0993,
        [MapCatalog.Stream] = 489.5982,
        [MapCatalog.Bay] = 425.1525,
    };

    private static IEnumerable<TestCaseData> OldDefaultCases()
    {
        foreach (var id in new[] { MapCatalog.Pond, MapCatalog.Stream, MapCatalog.Bay })
            foreach (var mode in new[] { FishingMode.Lure, FishingMode.Pole })
                yield return new TestCaseData(id, mode).SetDescription($"B13-12 {id} {mode} 旧默认岸上落点 (330,565) 在岸区外：载入时安排到岸区内 (350, {DefaultY[id]})，模式、地图不变").SetName($"Old_spot_outside_is_rearranged({id},{mode})");
    }

    [TestCaseSource(nameof(OldDefaultCases))]
    public void Old_spot_outside_is_rearranged(string mapId, FishingMode mode)
    {
        var map = Maps.Find(mapId)!;
        Assert.That(map.Shore.Contains(new ScenePoint(330, 565)), Is.False, "前置：旧默认点在新图里无效");
        var prefs = new PetPrefs { Mode = mode.ToString(), MapId = mapId, HasSpot = true, SpotX = 330, SpotY = 565 };
        var c = PetController.FromPrefs(new DesktopLayout(), Maps, prefs);
        Assert.That((c.State.Mode, c.State.MapId), Is.EqualTo((mode, mapId)));
        var spot = c.State.Spot!.Value;
        Assert.That(spot.X, Is.EqualTo(350));
        Assert.That(spot.Y, Is.EqualTo(DefaultY[mapId]).Within(0.001));
        Assert.That(map.Shore.Contains(spot), Is.True);
        Assert.That(c.ToPrefs().HasSpot, Is.True);
    }

    [TestCase(MapCatalog.Pond, 570, 449, Description = "B13-13 map1 旧落点 (570,449) 仍在岸区：原样沿用")]
    [TestCase(MapCatalog.Stream, 790, 437, Description = "B13-13 map2 旧落点 (790,437) 仍在岸区：原样沿用")]
    [TestCase(MapCatalog.Bay, 1010, 480, Description = "B13-13 map3 旧落点 (1010,480) 仍在岸区：原样沿用")]
    public void Old_spot_inside_is_kept(string mapId, double x, double y)
    {
        foreach (var mode in ShoreModes)
        {
            var c = PetController.FromPrefs(new DesktopLayout(), Maps, new PetPrefs { Mode = mode.ToString(), MapId = mapId, HasSpot = true, SpotX = x, SpotY = y });
            Assert.That(c.State.Spot, Is.EqualTo(new ScenePoint(x, y)), $"{mode}");
            Assert.That((c.State.Mode, c.State.MapId), Is.EqualTo((mode, mapId)));
        }
    }

    // ---- 落漂 ----

    [Test(Description = "B13-14 落漂点：5 个样例脚点、岸区最左最右的点，落漂都在浅水多边形里；在脚点右边 129；角色横向移动 100，落漂跟着移动 100")]
    public void Float_follows_the_feet_on_the_water()
    {
        foreach (var (mapId, feet) in SampleFeet())
        {
            var map = Maps.Find(mapId)!;
            var b = map.Shore.Bounds;
            var ends = new[] { b.Left + 2, b.Right - 2 }.Select(x => { var s = map.Shore.VerticalSpan(x)!.Value; return new ScenePoint(x, (s.Top + s.Bottom) / 2); });
            foreach (var p in feet.Concat(ends))
            {
                Assert.That(map.Shore.Contains(p), Is.True, $"{mapId} 前置 {p} 在岸区");
                var f = SpotPlanner.FloatPoint(map, p);
                Assert.That(map.Shallow.Contains(f), Is.True, $"{mapId} 脚点 {p} 的落漂 {f}");
            }
            foreach (var p in feet.Take(4))
            {
                var f = SpotPlanner.FloatPoint(map, p);
                Assert.That(f.X, Is.EqualTo(p.X + 129), $"{mapId} {p}");
                var moved = SpotPlanner.FloatPoint(map, new ScenePoint(p.X + 100, p.Y));
                Assert.That(moved.X - f.X, Is.EqualTo(100).Within(1e-9), $"{mapId} {p} 右移 100");
                Assert.That(map.Shallow.Contains(moved), Is.True);
            }
            // 到浅水右端为止：夹在右端往里 20
            var far = SpotPlanner.FloatPoint(map, new ScenePoint(b.Right - 2, 0));
            Assert.That(far.X, Is.EqualTo(map.Shallow.Bounds.Right - 20).Within(1e-9), mapId);
            var near = SpotPlanner.FloatPoint(map, new ScenePoint(map.Shallow.Bounds.Left - 400, 0));
            Assert.That(near.X, Is.EqualTo(map.Shallow.Bounds.Left + 20).Within(1e-9), mapId);
        }
    }

    [Test(Description = "B13-14 落漂取浅水在那条竖线上的中点：矩形水面 y 650—750 上落在 700")]
    public void Float_is_the_middle_of_the_water_column()
    {
        var map = MapDef.InCanvas("r", "r",
            new[] { new ScenePoint(100, 500), new ScenePoint(1500, 500), new ScenePoint(1500, 600), new ScenePoint(100, 600) },
            new[] { new ScenePoint(100, 650), new ScenePoint(1500, 650), new ScenePoint(1500, 750), new ScenePoint(100, 750) }, 300);
        Assert.That(SpotPlanner.FloatPoint(map, new ScenePoint(400, 550)), Is.EqualTo(new ScenePoint(529, 700)));
    }

    // ---- 换美术不动玩法数据 ----

    [Test(Description = "B13-15 鱼种目录不变：六种 TMP_F…，每图鱼池 4 种，权重、体长、售价参数、ContentVersion 和改之前逐项相等")]
    public void Fish_catalog_is_unchanged()
    {
        var fish = FishCatalog.CreateTemporary();
        Assert.That(FishCatalog.ContentVersion, Is.EqualTo("tmp_fish_0.1"));
        Assert.That(fish.All.Select(s => (s.Id, string.Join(",", s.MapIds), s.MinMm, s.MaxMm, s.Weight, s.PriceBase, s.PriceHalfSpan)), Is.EqualTo(new[]
        {
            ("TMP_F001", "map1,map2,map3", 60, 100, 40, 16, 4),
            ("TMP_F002", "map1,map2,map3", 120, 200, 40, 24, 6),
            ("TMP_F003", "map1,map2,map3", 240, 400, 16, 60, 15),
            ("TMP_F101", "map1", 450, 650, 4, 150, 30),
            ("TMP_F201", "map2", 600, 900, 4, 150, 30),
            ("TMP_F301", "map3", 900, 1300, 4, 150, 30),
        }));
        foreach (var map in Maps.All) Assert.That(fish.Pool(map.Id), Has.Count.EqualTo(4), map.Id);
    }

    // ---- 多边形本身 ----

    [Test(Description = "B13-07 多边形判定：凹形（U 形）的缺口里不算、两臂里算；不到 3 个顶点不成多边形")]
    public void Polygon_contains_and_spans()
    {
        // U 形：两臂 x 0—100、200—300，底 y 200—300
        var u = new ScenePolygon(new[]
        {
            new ScenePoint(0, 0), new ScenePoint(100, 0), new ScenePoint(100, 200), new ScenePoint(200, 200),
            new ScenePoint(200, 0), new ScenePoint(300, 0), new ScenePoint(300, 300), new ScenePoint(0, 300),
        });
        Assert.That(u.Contains(new ScenePoint(50, 50)), Is.True, "左臂");
        Assert.That(u.Contains(new ScenePoint(250, 50)), Is.True, "右臂");
        Assert.That(u.Contains(new ScenePoint(150, 50)), Is.False, "缺口");
        Assert.That(u.Contains(new ScenePoint(150, 250)), Is.True, "底");
        Assert.That(u.Contains(new ScenePoint(350, 50)), Is.False, "右外");
        Assert.That(u.Contains(new ScenePoint(-1, 150)), Is.False, "左外");
        Assert.That(u.Contains(new ScenePoint(150, 301)), Is.False, "下外");
        Assert.That((u.Bounds.Left, u.Bounds.Top, u.Bounds.Right, u.Bounds.Bottom), Is.EqualTo((0.0, 0.0, 300.0, 300.0)));
        Assert.That(u.VerticalSpan(50), Is.EqualTo(((double, double)?)(0.0, 300.0)));
        Assert.That(u.VerticalSpan(150), Is.EqualTo(((double, double)?)(200.0, 300.0)), "缺口那条竖线只穿过底");
        Assert.That(u.VerticalSpan(301), Is.Null);
        Assert.That(u.VerticalSpan(-1), Is.Null);
        // 往右的射线正好穿过顶点：菱形右角 (100,50) 只算一次，中间的点在里面、外面的点在外面
        var diamond = new ScenePolygon(new[] { new ScenePoint(50, 0), new ScenePoint(100, 50), new ScenePoint(50, 100), new ScenePoint(0, 50) });
        Assert.That(diamond.Contains(new ScenePoint(25, 50)), Is.True, "射线过右角");
        Assert.That(diamond.Contains(new ScenePoint(50, 50)), Is.True);
        Assert.That(diamond.Contains(new ScenePoint(-10, 50)), Is.False, "射线过左右两个角");
        Assert.That(diamond.Contains(new ScenePoint(50, 0.5)), Is.True, "上角下面一点");
        Assert.That(diamond.Contains(new ScenePoint(60, 0.5)), Is.False, "上角右边一点");
        Assert.That(diamond.VerticalSpan(50), Is.EqualTo(((double, double)?)(0.0, 100.0)), "竖线正好穿过上下两个角");
        Assert.That(diamond.VerticalSpan(100), Is.Null, "只碰到右角不算穿过");
        Assert.That(diamond.VerticalSpan(0), Is.EqualTo(((double, double)?)(50.0, 50.0)), "左角：两条边在同一点相交");
        Assert.Throws<ArgumentException>(() => new ScenePolygon(new[] { new ScenePoint(0, 0), new ScenePoint(1, 1) }));
        Assert.DoesNotThrow(() => new ScenePolygon(new[] { new ScenePoint(0, 0), new ScenePoint(1, 1), new ScenePoint(1, 0) }));
    }

    [Test(Description = "B13-07 竖线穿过两段时取长的一段：横放的 E 形左边那条竖线穿过三段，取中间最长的")]
    public void Vertical_span_takes_the_longest_piece()
    {
        // 竖线 x 50 穿过 y 100—110、120—160、170—175 三段（右侧连成一体）
        var e = new ScenePolygon(new[]
        {
            new ScenePoint(0, 100), new ScenePoint(200, 100), new ScenePoint(200, 175), new ScenePoint(0, 175), new ScenePoint(0, 170),
            new ScenePoint(100, 170), new ScenePoint(100, 160), new ScenePoint(0, 160), new ScenePoint(0, 120), new ScenePoint(100, 120),
            new ScenePoint(100, 110), new ScenePoint(0, 110),
        });
        Assert.That(e.VerticalSpan(50), Is.EqualTo(((double, double)?)(120.0, 160.0)));
        Assert.That(e.VerticalSpan(150), Is.EqualTo(((double, double)?)(100.0, 175.0)));
        // 一样长时取上面那段（结果确定，不随顶点顺序变）
        var comb = new ScenePolygon(new[]
        {
            new ScenePoint(0, 0), new ScenePoint(200, 0), new ScenePoint(200, 30), new ScenePoint(0, 30),
            new ScenePoint(0, 20), new ScenePoint(100, 20), new ScenePoint(100, 10), new ScenePoint(0, 10),
        });
        Assert.That(comb.VerticalSpan(50), Is.EqualTo(((double, double)?)(0.0, 10.0)));
        // 斜边上按比例取交点
        var tri = new ScenePolygon(new[] { new ScenePoint(0, 0), new ScenePoint(100, 100), new ScenePoint(0, 100) });
        Assert.That(tri.VerticalSpan(25), Is.EqualTo(((double, double)?)(25.0, 100.0)));
        Assert.That(tri.Contains(new ScenePoint(25, 26)), Is.True);
        Assert.That(tri.Contains(new ScenePoint(25, 24)), Is.False);
    }
}
