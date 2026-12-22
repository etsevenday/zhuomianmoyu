using Moyu.Core.Play;
using Moyu.Core.Rooms;
using Moyu.Core.Scene;

namespace Moyu.Core.Tests;

/// <summary>
/// B14 用例表里的房间同步（同图房间 01 §4.5、SIM-07、ART-003-05）：入房快照、换装、换角色、重进、迁移都带角色和帽衣竿；
/// 手套和场景主题不再同步；没见过的外观 ID 按基础显示；规则版本升到 3。联机沿用 B9 的内存假房间服务（同一个分部类）。
/// </summary>
public partial class B9CaseTests
{
    private record Look(string Role, string Hat, string Cloth, string Rod);

    private static Look LookOf(RoomMember m) => new(m.Role, m.Hat, m.Cloth, m.Rod);

    private static MemberProfile Wear(string id, Look look, FishingMode mode = FishingMode.Lure, TankSnapshot? tank = null) => new()
    {
        Name = id.ToUpperInvariant(),
        Mode = mode,
        Role = look.Role,
        Hat = look.Hat,
        Cloth = look.Cloth,
        Rod = look.Rod,
        Tank = tank ?? TankSnapshot.NotSet,
    };

    /// <summary>先把资料穿好再进房（进房时交的就是这份）。</summary>
    private static RoomLink EnterDressed(Lobby lobby, string id, Look look)
    {
        var link = lobby.Make(id);
        link.UpdateProfile(Wear(id, look));
        link.Out.Clear();
        return lobby.Enter(id);
    }

    /// <summary>每一端看到的每个人的外观都等于 want。</summary>
    private static void AssertLooks(Lobby lobby, IDictionary<string, Look> want)
    {
        foreach (var viewer in lobby.Members)
        {
            var room = lobby.Links[viewer].Room!;
            Assert.That(room.Members.Select(m => m.Id), Is.EquivalentTo(want.Keys), viewer);
            foreach (var (id, look) in want) Assert.That(LookOf(room.Find(id)!), Is.EqualTo(look), $"{viewer} 看 {id}");
        }
    }

    private static readonly Dictionary<string, Look> FiveLooks = new()
    {
        ["a"] = new("F01", "HAT_white-dawn", "CLOTH_green-frog", "ROD_blue-chart"),
        ["b"] = new("F02", "HAT_gold-crane", "BASE_CLOTH", "ROD_purple-kite"),
        ["c"] = new("F03", "BASE_HAT", "CLOTH_gold-crane", "BASE_ROD"),
        ["d"] = new("F04", "HAT_purple-ink", "CLOTH_white-linen", "ROD_gold-koi"),
        ["e"] = new("F05", "HAT_blue-glaze", "CLOTH_purple-aurora", "ROD_green-tea"),
    };

    [Test(Description = "B14-73 SIM-07、ART-003-05：5 人各穿各的，第 5 人加入后每端看到的 5 个人的角色、帽、衣、竿都和本人资料一致")]
    public void Join_snapshot_carries_role_and_outfit()
    {
        var lobby = new Lobby();
        foreach (var (id, look) in FiveLooks) EnterDressed(lobby, id, look);
        Assert.That(lobby.Members, Has.Count.EqualTo(5));
        AssertConverged(lobby);
        AssertLooks(lobby, FiveLooks);
    }

    [Test(Description = "B14-74 SIM-07：两人都选 F02、装备不同，允许；两人各是各的装备")]
    public void Same_role_different_outfit()
    {
        var lobby = new Lobby();
        var looks = new Dictionary<string, Look>
        {
            ["a"] = new("F02", "HAT_gold-sun", "CLOTH_gold-sun", "ROD_gold-sun"),
            ["b"] = new("F02", "BASE_HAT", "CLOTH_white-knit", "ROD_white-knit"),
        };
        foreach (var (id, look) in looks) EnterDressed(lobby, id, look);
        AssertConverged(lobby);
        AssertLooks(lobby, looks);
    }

    [Test(Description = "B14-75 ART-003-05：3 人房里成员 B 换帽、再换角色，房主 A 换竿——其余两端跟着变，别人的不变，换装的人位置不变")]
    public void Outfit_and_role_changes_sync()
    {
        var lobby = new Lobby();
        var looks = new Dictionary<string, Look>
        {
            ["a"] = new("F01", "BASE_HAT", "BASE_CLOTH", "BASE_ROD"),
            ["b"] = new("F03", "HAT_green-tea", "CLOTH_green-tea", "ROD_green-tea"),
            ["c"] = new("F06", "HAT_blue-chart", "BASE_CLOTH", "ROD_white-dawn"),
        };
        foreach (var (id, look) in looks) EnterDressed(lobby, id, look);
        var layout = Layout(lobby.Links["a"].Room!);

        looks["b"] = looks["b"] with { Hat = "HAT_purple-moth" };
        lobby.Links["b"].UpdateProfile(Wear("b", looks["b"]));
        lobby.Run();
        AssertLooks(lobby, looks);

        looks["b"] = looks["b"] with { Role = "F05" };
        lobby.Links["b"].UpdateProfile(Wear("b", looks["b"]));
        lobby.Run();
        AssertLooks(lobby, looks);

        looks["a"] = looks["a"] with { Rod = "ROD_gold-whale" };
        lobby.Links["a"].UpdateProfile(Wear("a", looks["a"]));
        lobby.Run();
        AssertLooks(lobby, looks);
        Assert.That(Layout(lobby.Links["a"].Room!), Is.EqualTo(layout), "换装不动位置、次序、房主");
        AssertConverged(lobby);
    }

    [Test(Description = "B14-76 ART-003-05：B 离开再加入、房主 A 离开迁移给 C、A 再加入——每次之后各端看到的每个人的角色和装备都不变")]
    public void Looks_survive_rejoin_and_migration()
    {
        var lobby = new Lobby();
        var looks = new Dictionary<string, Look>
        {
            ["a"] = new("F04", "HAT_gold-hour", "BASE_CLOTH", "ROD_gold-hour"),
            ["b"] = new("F02", "HAT_white-ferry", "CLOTH_blue-swallow", "BASE_ROD"),
            ["c"] = new("F06", "BASE_HAT", "CLOTH_purple-ink", "ROD_purple-ink"),
        };
        foreach (var (id, look) in looks) EnterDressed(lobby, id, look);

        lobby.Links["b"].Leave();
        lobby.Run();
        AssertLooks(lobby, looks.Where(kv => kv.Key != "b").ToDictionary(kv => kv.Key, kv => kv.Value));
        EnterDressed(lobby, "b", looks["b"]); // 网页每次进房都新建一个连接，资料从档里重新读
        AssertLooks(lobby, looks);

        lobby.Links["a"].Leave();
        lobby.Run();
        Assert.That(lobby.Links["c"].IsHost, Is.True, "迁移给 C");
        AssertLooks(lobby, looks.Where(kv => kv.Key != "a").ToDictionary(kv => kv.Key, kv => kv.Value));
        EnterDressed(lobby, "a", looks["a"]);
        AssertLooks(lobby, looks);
        AssertConverged(lobby);
    }

    [Test(Description = "B14-77 01 §4.5：资料里没有手套和场景主题（P2 十段：名字、模式、角色、帽、衣、竿、背景缸）；房主改背景缸大家跟着更新；本人档里的背景缸选择在房里、离房后都不变")]
    public void Glove_and_scene_are_gone_tank_follows_host()
    {
        Assert.That(typeof(MemberProfile).GetProperty("Glove"), Is.Null);
        Assert.That(typeof(MemberProfile).GetProperty("SceneSkin"), Is.Null);
        Assert.That(typeof(RoomMember).GetProperty("Glove"), Is.Null);
        Assert.That(typeof(RoomMember).GetProperty("SceneSkin"), Is.Null);
        var wire = RoomWire.Profile(Wear("x", new("F03", "HAT_gold-koi", "CLOTH_gold-koi", "ROD_gold-koi")));
        Assert.That(wire.Split('|'), Is.EqualTo(new[] { "P2", "X", "Lure", "F03", "HAT_gold-koi", "CLOTH_gold-koi", "ROD_gold-koi", "", "0", "" }));

        // b 自己的档设了自己的缸当背景
        var mine = new PlayEngine(PlayEngine.NewProfile("b", 1, SkinCatalog.CreateWardrobe()), FishCatalog.CreateTemporary(), SkinCatalog.CreateWardrobe());
        Assert.That(mine.SetBackground(PlayEngine.FirstTankId), Is.True);

        var lobby = new Lobby();
        var plain = new Look("F01", "BASE_HAT", "BASE_CLOTH", "BASE_ROD");
        EnterDressed(lobby, "a", plain);
        EnterDressed(lobby, "b", plain);
        var b = lobby.Links["b"];
        Assert.That(b.Room!.ViewTank("a").State, Is.EqualTo(TankViewState.NotSet));
        lobby.Links["a"].UpdateProfile(Wear("a", plain, tank: new TankSnapshot("tank1", new[] { ("TMP_F001", 120), ("TMP_F002", 240) }, 20)));
        lobby.Run();
        Assert.That(b.Room.Host!.Tank.Fish, Has.Count.EqualTo(2));
        lobby.Links["a"].UpdateProfile(Wear("a", plain, tank: new TankSnapshot("tank1", new[] { ("TMP_F001", 120) }, 20)));
        lobby.Run();
        Assert.That(b.Room.Host!.Tank.Fish, Is.EqualTo(new[] { ("TMP_F001", 120) }), "跟房主更新");
        Assert.That(mine.Profile.BackgroundTankId, Is.EqualTo(PlayEngine.FirstTankId), "房里不改本人档");
        b.Leave();
        lobby.Run();
        Assert.That(mine.Profile.BackgroundTankId, Is.EqualTo(PlayEngine.FirstTankId), "离房后还是本人的选择");
    }

    [Test(Description = "B14-78 09 反例：收到装备 ID 不在清单里（或部位不对、角色不认识）的成员资料，那一项按基础显示、认得的项照旧，不报错，不影响别的成员")]
    public void Unknown_ids_show_as_base()
    {
        var lobby = new Lobby();
        var looks = new Dictionary<string, Look>
        {
            ["a"] = new("F02", "HAT_gold-crane", "CLOTH_gold-crane", "ROD_gold-crane"),
            ["b"] = new("F05", "HAT_white-dawn", "BASE_CLOTH", "ROD_blue-glaze"),
            ["c"] = new("F03", "BASE_HAT", "BASE_CLOTH", "BASE_ROD"),
        };
        foreach (var (id, look) in looks) EnterDressed(lobby, id, look);

        // c 发来：角色不认识、帽子没见过、衣服位置放着竿、竿是旧外观
        lobby.Links["c"].Out.Add(LinkCommand.MemberData("P2|C|Lure|F99|HAT_nope|ROD_gold-koi|WEB_ROD_01||0|"));
        Assert.DoesNotThrow(() => lobby.Run());
        looks["c"] = new("F01", "BASE_HAT", "BASE_CLOTH", "BASE_ROD");
        AssertLooks(lobby, looks, skipSelf: "c");

        // 认得的项照旧：帽子认得、衣服是帽子、竿没见过
        lobby.Links["c"].Out.Add(LinkCommand.MemberData("P2|C|Lure|F06|HAT_gold-sun|HAT_gold-sun|NOPE||0|"));
        lobby.Run();
        looks["c"] = new("F06", "HAT_gold-sun", "BASE_CLOTH", "BASE_ROD");
        AssertLooks(lobby, looks, skipSelf: "c");

        var parsed = RoomWire.ParseProfile("P2|C|Pole|F04|HAT_white-knit|CLOTH_white-knit|ROD_white-knit||0|")!;
        Assert.That((parsed.Role, parsed.Hat, parsed.Cloth, parsed.Rod, parsed.Mode), Is.EqualTo(("F04", "HAT_white-knit", "CLOTH_white-knit", "ROD_white-knit", FishingMode.Pole)));
        var bases = RoomWire.ParseProfile("P2|C|Lure|F02|BASE_HAT|BASE_CLOTH|BASE_ROD||0|")!;
        Assert.That((bases.Hat, bases.Cloth, bases.Rod), Is.EqualTo(("BASE_HAT", "BASE_CLOTH", "BASE_ROD")));
    }

    /// <summary>同 AssertLooks，但 skipSelf 那一端看自己不比（本人的资料是本端原样的，不经过解析）。</summary>
    private static void AssertLooks(Lobby lobby, IDictionary<string, Look> want, string skipSelf)
    {
        foreach (var viewer in lobby.Members.Where(v => v != skipSelf))
        {
            var room = lobby.Links[viewer].Room!;
            foreach (var (id, look) in want) Assert.That(LookOf(room.Find(id)!), Is.EqualTo(look), $"{viewer} 看 {id}");
        }
    }

    // ---- B14 变异测试补的：联机协议里以前没有测试走到的几处（B9 的代码，这批改了 RoomLink 才被变异测试扫到） ----

    [Test(Description = "B14-104 B9 协议补测：还没进房时收到的有人进房不记；后来本人建房，那个人的资料到了也不加进房间")]
    public void Join_notice_before_entering_is_ignored()
    {
        var a = Solo("a");
        a.MemberJoined("x");
        Assert.That(a.Room, Is.Null);
        Assert.That(a.Out, Is.Empty);
        a.Entered("a", new[] { "a" }, null, null, NoProfiles, M1, null);
        a.MemberData("x", ProfileOf("X"));
        Assert.That(a.Room!.Members.Select(m => m.Id), Is.EqualTo(new[] { "a" }), "进房前的通知不算 x 在房间服务里");
    }

    [Test(Description = "B14-105 B9 协议补测：已进房的成员收到房主的新快照（同代次新修订，不在迁移中）里没有本人，按连接中断离开，不再改镜像")]
    public void Snapshot_without_self_drops_member()
    {
        var lobby = Four("a", "b", "c");
        var b = lobby.Links["b"];
        var room = b.Room!;
        var before = Layout(room);
        b.Notes.Clear();
        b.LobbyData(SnapOf(room.Epoch, "a", 99, ("a", room.Find("a")!.Spot), ("c", room.Find("c")!.Spot)));
        Assert.That(b.Room, Is.Null);
        Assert.That(Notes(b, LinkNoteKind.SelfRemoved).Count(), Is.EqualTo(1));
        Assert.That(Notes(b, LinkNoteKind.Changed), Is.Empty, "离开了就不再出变化");
        Assert.That(b.Out.Count(o => o.Op == LinkOp.Leave), Is.EqualTo(1));
        Assert.That(Layout(room), Is.Not.EqualTo(before), "旧镜像已按快照改过，但本端已经不用它");
    }

    [Test(Description = "B14-106 B9 协议补测：房主自己选位放得下就发新快照、别人跟着改；放不下不发")]
    public void Host_place_publishes_only_when_placed()
    {
        var lobby = Four("a", "b");
        var a = lobby.Links["a"];
        var target = FreeShorePoint(a.Room!);
        lobby.Data.TryGetValue("room", out var snap);
        var (r, place) = a.Place(target);
        Assert.That((r, place), Is.EqualTo((RoomResult.Ok, (PlaceResult?)PlaceResult.Placed)));
        Assert.That(a.Out.Count(o => o.Key == "room"), Is.EqualTo(1));
        lobby.Run();
        Assert.That(lobby.Links["b"].Room!.Find("a")!.Spot, Is.EqualTo((ScenePoint?)target));
        AssertConverged(lobby);
        var blocked = a.Place(lobby.Links["a"].Room!.Find("b")!.Spot!.Value);
        Assert.That(blocked.Place, Is.Not.EqualTo(PlaceResult.Placed));
        Assert.That(a.Out, Is.Empty, "放不下不发快照");
        Assert.That(lobby.Data["room"], Is.Not.EqualTo(snap));
    }

    [Test(Description = "B14-107 B9 协议补测：进了房的本人动一下，给房里每个人发一次 T，别人各出一条好友动作；离开以后再动、再离开都不发")]
    public void Act_broadcasts_in_room_only()
    {
        var lobby = Four("a", "b", "c");
        var b = lobby.Links["b"];
        b.Act();
        Assert.That(b.Out.Select(o => (o.Op, o.Key, o.Text)), Is.EqualTo(new[] { (LinkOp.Broadcast, "", "T") }));
        lobby.Run();
        foreach (var id in new[] { "a", "c" })
            Assert.That(Notes(lobby.Links[id], LinkNoteKind.FriendAct).Select(n => n.MemberId), Is.EqualTo(new[] { "b" }), id);
        b.Leave();
        lobby.Run();
        b.Act();
        b.Leave();
        Assert.That(b.Out, Is.Empty);
    }

    [Test(Description = "B14-103 规则版本：B14 改了成员资料，规则版本升到 3、版本串是构建号加 /r3；同构建号的 /r2 端进新房、新端进 /r2 的房都按版本不一致离开；旧格式资料 P1 整条不认")]
    public void Wardrobe_rules_bump_version()
    {
        Assert.That(Room.RulesVersion, Is.EqualTo(3));
        var now = RoomLink.WireVersion("b9");
        Assert.That(now, Is.EqualTo("b9/r3"));
        var old = RoomLink.WireVersion("b9", 2);

        var lobby = new Lobby();
        lobby.Enter("a", version: now);
        Assert.That(lobby.Data["ver"], Is.EqualTo("b9/r3"));
        var o = lobby.Enter("o", version: old);
        Assert.That(o.Room, Is.Null);
        Assert.That(Notes(o, LinkNoteKind.VersionMismatch).Count(), Is.EqualTo(1));
        Assert.That(lobby.Members, Is.EqualTo(new[] { "a" }));

        var oldRoom = new Lobby();
        oldRoom.Enter("p", version: old);
        var n = oldRoom.Enter("n", version: now);
        Assert.That(n.Room, Is.Null);
        Assert.That(Notes(n, LinkNoteKind.VersionMismatch).Count(), Is.EqualTo(1));
        Assert.That(oldRoom.Members, Is.EqualTo(new[] { "p" }));

        Assert.That(RoomWire.ParseProfile("P1|a|Lure|BASE_CHAR|BASE_ROD|BASE_GLOVE|BASE_SCENE||0|"), Is.Null);
    }
}
