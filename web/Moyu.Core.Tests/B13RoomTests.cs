using Moyu.Core.Rooms;
using Moyu.Core.Scene;

namespace Moyu.Core.Tests;

/// <summary>
/// B13 用例表里的房间部分：五人房间（同图房间 01 §4.1、§4.4）、房间里的暂停摸鱼（Q35）、规则版本（开发方定）。
/// 房间状态机直接测；联机协议沿用 B9 的内存假房间服务（所以和 B9、B11 同一个分部类）。
/// </summary>
public partial class B9CaseTests
{
    private static RoomMember Member(string id, FishingMode mode = FishingMode.Lure, bool self = false) => new(id, id.ToUpperInvariant(), self, !self, mode);

    /// <summary>本人建房、再加 n 个人（都路亚），都加成功。</summary>
    private static Room RoomOf(int n)
    {
        var room = Room.Create(Maps, RoomKind.Simulated, Member("me", self: true), M1, null);
        for (int i = 1; i <= n; i++) Assert.That(room.Add(Member("f" + i)), Is.EqualTo(RoomResult.Ok));
        return room;
    }

    private static Dictionary<string, ScenePoint?> SpotsOf(Room room) => room.Members.ToDictionary(m => m.Id, m => m.Spot);

    [Test(Description = "B13-90 上限 5 人含房主：4 人时第 5 人加入成功、5/5；第 6 人被拒，原来 5 人都在、位置和房主不变")]
    public void Room_holds_five()
    {
        Assert.That(Room.Capacity, Is.EqualTo(5));
        var room = RoomOf(3);
        Assert.That(room.Members, Has.Count.EqualTo(4));
        Assert.That(room.Add(Member("f4")), Is.EqualTo(RoomResult.Ok));
        Assert.That(room.Members, Has.Count.EqualTo(5));
        Assert.That(room.Find("f4")!.Spot, Is.Not.Null);
        var before = SpotsOf(room);
        var sixth = Member("f5");
        Assert.That(room.Add(sixth), Is.EqualTo(RoomResult.Full));
        Assert.That(room.Members.Select(m => m.Id), Is.EqualTo(new[] { "me", "f1", "f2", "f3", "f4" }));
        Assert.That(SpotsOf(room), Is.EqualTo(before));
        Assert.That(room.HostId, Is.EqualTo("me"));
        Assert.That(sixth.Spot, Is.Null, "被拒的人没有落点");
    }

    [Test(Description = "B13-90 联机：房主收到第 6 人的进房、资料和我来了，都不加人、快照不变")]
    public void Host_does_not_add_a_sixth()
    {
        var lobby = Four("a", "b", "c", "d", "e");
        var a = lobby.Links["a"];
        Assert.That(a.Room!.Members, Has.Count.EqualTo(5));
        AssertConverged(lobby);
        var snap = lobby.Data["room"];
        a.MemberJoined("f");
        a.MemberData("f", RoomWire.Profile(new MemberProfile { Name = "F" }));
        a.Message("f", "J|" + RoomWire.Profile(new MemberProfile { Name = "F" }));
        lobby.Run();
        Assert.That(a.Room!.Members.Select(m => m.Id), Is.EqualTo(new[] { "a", "b", "c", "d", "e" }));
        Assert.That(lobby.Data["room"], Is.EqualTo(snap));
        Assert.That(() => lobby.Enter("f"), Throws.InvalidOperationException, "假服务也按 5 人满员");
    }

    [Test(Description = "B13-91 满员后有人走：走的人位置立即释放（新人被安排到他原来的位置 x 710）；新人加入成功、在岸区里，5/5")]
    public void Leaving_frees_a_seat()
    {
        var room = RoomOf(4);
        var gone = room.Find("f2")!;
        var seat = gone.Spot!.Value;
        Assert.That(seat.X, Is.EqualTo(710), "前置：f2 排在第三位");
        Assert.That(room.Remove("f2"), Is.EqualTo(RoomResult.Ok));
        Assert.That(gone.Spot, Is.Null);
        Assert.That(room.Members, Has.Count.EqualTo(4));
        var others = SpotsOf(room);
        var fresh = Member("g");
        Assert.That(room.Add(fresh), Is.EqualTo(RoomResult.Ok));
        Assert.That(fresh.Spot, Is.EqualTo(seat));
        Assert.That(room.Map.Shore.Contains(fresh.Spot!.Value), Is.True);
        Assert.That(room.Members, Has.Count.EqualTo(5));
        Assert.That(room.Members.Where(m => m != fresh).ToDictionary(m => m.Id, m => m.Spot), Is.EqualTo(others), "别人不动");
    }

    [Test(Description = "B13-92 断线的人回来时已满：5/5 一人断线被移除、另一人补进来；断线的人重新加入被拒，不挤走补进来的人")]
    public void Rejoin_into_a_full_room_is_refused()
    {
        var room = RoomOf(4);
        Assert.That(room.Remove("f1"), Is.EqualTo(RoomResult.Ok));
        Assert.That(room.Add(Member("g")), Is.EqualTo(RoomResult.Ok));
        var before = SpotsOf(room);
        Assert.That(room.Add(Member("f1")), Is.EqualTo(RoomResult.Full));
        Assert.That(SpotsOf(room), Is.EqualTo(before));
        Assert.That(room.Find("g"), Is.Not.Null);
        Assert.That(room.Find("f1"), Is.Null);
    }

    [Test(Description = "B13-92 联机：5 人房 b 被确认断线、f 补进来；b 回来报我来了，房主不加、f 仍在，5/5")]
    public void Dropped_member_cannot_come_back_into_a_full_room()
    {
        var lobby = Four("a", "b", "c", "d", "e");
        var a = lobby.Links["a"];
        lobby.Remove("b", dropped: true);
        lobby.Run();
        lobby.Enter("f");
        Assert.That(a.Room!.Members.Select(m => m.Id), Is.EqualTo(new[] { "a", "c", "d", "e", "f" }));
        var snap = lobby.Data["room"];
        a.Message("b", "J|" + RoomWire.Profile(new MemberProfile { Name = "B" }));
        lobby.Run();
        Assert.That(a.Room!.Find("b"), Is.Null);
        Assert.That(a.Room.Members.Select(m => m.Id), Is.EqualTo(new[] { "a", "c", "d", "e", "f" }));
        Assert.That(lobby.Data["room"], Is.EqualTo(snap));
        AssertConverged(lobby);
    }

    [Test(Description = "B13-93 规则版本：版本串是构建号加 /r 加规则版本（B13 是 r2，B14 起 r3，见 B14-103）；同一构建号下旧规则（/r1）或旧格式（只有构建号）进新房、新端进旧房都按版本不一致离开，房间不变")]
    public void Old_rules_cannot_share_a_room()
    {
        Assert.That(Room.RulesVersion, Is.GreaterThanOrEqualTo(2));
        var now = RoomLink.WireVersion("b7");
        Assert.That(now, Is.EqualTo("b7/r" + Room.RulesVersion));
        Assert.That(RoomLink.WireVersion("b7", 1), Is.EqualTo("b7/r1"));

        var lobby = new Lobby();
        lobby.Enter("a", version: now);
        lobby.Enter("b", version: now);
        Assert.That(lobby.Data["ver"], Is.EqualTo(now));
        var layout = Layout(lobby.Links["a"].Room!);
        foreach (var (id, old) in new[] { ("e", RoomLink.WireVersion("b7", 1)), ("g", "b7") })
        {
            var e = lobby.Enter(id, version: old);
            Assert.That(e.Room, Is.Null, old);
            Assert.That(Notes(e, LinkNoteKind.VersionMismatch).Count(), Is.EqualTo(1), old);
            Assert.That(lobby.Members, Is.EqualTo(new[] { "a", "b" }), old);
            Assert.That(lobby.MemberData.ContainsKey(id), Is.False, old);
        }
        Assert.That(Layout(lobby.Links["a"].Room!), Is.EqualTo(layout));
        AssertConverged(lobby);

        // 反过来：旧规则的房，新端进不去
        var oldRoom = new Lobby();
        oldRoom.Enter("o", version: RoomLink.WireVersion("b7", 1));
        var n = oldRoom.Enter("n", version: now);
        Assert.That(n.Room, Is.Null);
        Assert.That(Notes(n, LinkNoteKind.VersionMismatch).Count(), Is.EqualTo(1));
        Assert.That(oldRoom.Members, Is.EqualTo(new[] { "o" }));
    }

    [Test(Description = "B13-85 房间状态机：本人换摸鱼回什么都不改、模式位置不变；带着摸鱼加入、建房的人按路亚排在岸上")]
    public void Room_refuses_wade()
    {
        var room = RoomOf(1);
        var me = room.Find("me")!;
        Assert.That(room.Place("me", new ScenePoint(1010, 448)).Place, Is.EqualTo(PlaceResult.Placed));
        Assert.That(room.SetMode("me", FishingMode.Wade), Is.EqualTo(RoomResult.Unchanged));
        Assert.That((me.Mode, me.Spot), Is.EqualTo((FishingMode.Lure, (ScenePoint?)new ScenePoint(1010, 448))));
        Assert.That(room.SetMode("me", FishingMode.Pole), Is.EqualTo(RoomResult.Ok));
        Assert.That((me.Mode, me.Spot), Is.EqualTo((FishingMode.Pole, (ScenePoint?)new ScenePoint(1010, 448))), "岸上两种模式互换不动");

        var wader = Member("w", FishingMode.Wade);
        Assert.That(room.Add(wader), Is.EqualTo(RoomResult.Ok));
        Assert.That(wader.Mode, Is.EqualTo(FishingMode.Lure));
        Assert.That(room.Map.Shore.Contains(wader.Spot!.Value), Is.True);
        Assert.That(room.Map.Shallow.Contains(wader.Spot!.Value), Is.False);

        var host = Room.Create(Maps, RoomKind.Simulated, Member("h", FishingMode.Wade, self: true), M2, null);
        Assert.That(host.Find("h")!.Mode, Is.EqualTo(FishingMode.Lure));
        Assert.That(host.Map.Shore.Contains(host.Find("h")!.Spot!.Value), Is.True);
        var opened = Room.Open(Maps, RoomKind.Real, Member("o", FishingMode.Wade), MapCatalog.Bay);
        Assert.That(opened.Find("o")!.Mode, Is.EqualTo(FishingMode.Lure));
    }

    [Test(Description = "B13-85 联机：成员发来切摸鱼的请求房主不理不回；带摸鱼的快照、资料整条不认；本人切摸鱼当场被拒、什么都不发")]
    public void Link_refuses_wade()
    {
        var lobby = Four("a", "b");
        var a = lobby.Links["a"];
        var b = lobby.Links["b"];
        var host = a.Room!;
        var bSpot = host.Find("b")!.Spot;
        var snap = lobby.Data["room"];

        lobby.Queue("a", l => l.Message("b", $"Q|50|1|{M1}|mode|Wade"));
        lobby.Run();
        Assert.That((host.Find("b")!.Mode, host.Find("b")!.Spot), Is.EqualTo((FishingMode.Lure, bSpot)));
        Assert.That(lobby.Sent.Where(s => s.Text.StartsWith("A|50|")), Is.Empty, "不回");
        Assert.That(lobby.Data["room"], Is.EqualTo(snap));

        var forged = RoomWire.Snapshot(new RoomSnapshot(1, "a", M1,
            host.Members.Select(m => new RoomSnapshot.Entry(m.Id, m.JoinOrder, m.Id == "a" ? FishingMode.Wade : m.Mode, m.Spot))), 999);
        Assert.That(RoomWire.ParseSnapshot(forged), Is.Null);
        var mirror = Layout(b.Room!);
        b.LobbyData(forged);
        Assert.That(Layout(b.Room!), Is.EqualTo(mirror));

        var wadeProfile = RoomWire.Profile(new MemberProfile { Name = "A2", Mode = FishingMode.Wade });
        Assert.That(RoomWire.ParseProfile(wadeProfile), Is.Null);
        b.MemberData("a", wadeProfile);
        Assert.That(b.Room!.Find("a")!.Name, Is.EqualTo("A"));
        a.MemberJoined("e");
        a.MemberData("e", wadeProfile);
        Assert.That(host.Find("e"), Is.Null, "资料读不懂，不加人");

        foreach (var name in new[] { "Wade", "1", "Fly" }) Assert.That(RoomWire.Mode(name), Is.Null, name);
        Assert.That(RoomWire.Mode("Lure"), Is.EqualTo(FishingMode.Lure));
        Assert.That(RoomWire.Mode("Pole"), Is.EqualTo(FishingMode.Pole));

        lobby.Run();
        lobby.Sent.Clear();
        Assert.That(b.SetMode(FishingMode.Wade), Is.EqualTo(RoomResult.Unchanged));
        Assert.That(b.Out, Is.Empty);
        Assert.That(a.SetMode(FishingMode.Wade), Is.EqualTo(RoomResult.Unchanged));
        Assert.That(a.Out, Is.Empty);
        Assert.That(host.Find("a")!.Mode, Is.EqualTo(FishingMode.Lure));

        // 本人还能正常换手竿；之后的"我来了"资料里也还是手竿
        Assert.That(b.SetMode(FishingMode.Pole), Is.EqualTo(RoomResult.Ok));
        lobby.Run();
        Assert.That(host.Find("b")!.Mode, Is.EqualTo(FishingMode.Pole));
        AssertConverged(lobby);
    }
}
