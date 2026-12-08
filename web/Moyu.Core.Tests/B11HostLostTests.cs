using Moyu.Core.Rooms;
using Moyu.Core.Scene;

namespace Moyu.Core.Tests;

/// <summary>
/// B11 用例表（doc/测试用例/B11 房主断网迁移.md）里方式为 N 的用例：房主断网时成员自己确认失联（Q28 选 A，01 §4.4.1）。
/// 房主每 2 秒广播"房主在"（K），成员 8 秒没收到房主任何消息就移除房主、进迁移；房主断线等 120 秒、正常离开等 10 秒。
/// 沿用 B9 的假房间服务：Cut 是断了网但服务那边还挂着名（Steam 实测约 89 秒才换所有者，B10-M8），Blocked 是点对点按方向丢。
/// </summary>
public partial class B9CaseTests
{
    private const long HostLost = RoomLink.HostLostTimeoutMs;
    private static readonly string[] Bcd = { "b", "c", "d" };

    private static int HostBeats(Lobby lobby, string to) => lobby.Sent.Count(s => s.From == "a" && s.To == to && s.Text == "K");

    /// <summary>a 第 5 秒最后一次报"房主在"后断网（服务那边还挂着名）；返回时 Now = 5000，提示和发送记录已清空。</summary>
    private static Lobby HostCutAt5s(params string[] ids)
    {
        var lobby = Four(ids);
        Pass(lobby, 5000);
        lobby.Cut.Add("a");
        lobby.ClearNotes();
        lobby.Sent.Clear();
        return lobby;
    }

    /// <summary>走到 Now = at。</summary>
    private static void PassTo(Lobby lobby, long at) => Pass(lobby, at - lobby.Now);

    private static IEnumerable<LinkNoteKind> Kinds(RoomLink l) => l.Notes.Select(n => n.Kind).Where(k => k != LinkNoteKind.Changed);

    private static string SnapOf(int epoch, string? host, int rev, params (string Id, ScenePoint? Spot)[] members) =>
        RoomWire.Snapshot(new RoomSnapshot(epoch, host, M1, members.Select((m, i) => new RoomSnapshot.Entry(m.Id, i, FishingMode.Lure, m.Spot))), rev);

    [Test(Description = "B11-01 房主每 2 秒给每个成员报一次房主在：差 1 毫秒不发；成员不发；不出提示")]
    public void Host_beats_to_members()
    {
        var lobby = Four();
        lobby.Now = 1000;
        lobby.Tick();
        foreach (var id in Bcd) Assert.That(HostBeats(lobby, id), Is.EqualTo(1), id);
        Assert.That(lobby.Sent.Where(s => s.Text == "K").Select(s => s.From).Distinct(), Is.EqualTo(new[] { "a" }), "成员不发");
        Assert.That(lobby.Sent.Any(s => s.Text == "K" && s.To == "a"), Is.False);
        lobby.Now += Beat - 1;
        lobby.Tick();
        Assert.That(HostBeats(lobby, "b"), Is.EqualTo(1), "差 1 毫秒");
        lobby.Now += 1;
        lobby.Tick();
        foreach (var id in Bcd) Assert.That(HostBeats(lobby, id), Is.EqualTo(2), id);
        Assert.That(lobby.Links.Values.SelectMany(Kinds), Is.Empty, "报房主在不出任何提示");
    }

    [Test(Description = "B11-02 房主断网：差 1 毫秒到 8 秒房主还在；到 8 秒 b、c、d 各自移除房主、进迁移、各提示一次房主已离开（不是已断线）；地图、代次、各人落点不变；确认时不再发东西")]
    public void Member_confirms_host_lost_after_the_threshold()
    {
        var lobby = HostCutAt5s();
        var spots = lobby.Links["b"].Room!.Members.Where(m => m.Id != "a").ToDictionary(m => m.Id, m => m.Spot);
        Pass(lobby, Silence - 1);
        foreach (var id in Bcd)
        {
            var r = lobby.Links[id].Room!;
            Assert.That((r.HostId, r.Migrating, r.Find("a") != null), Is.EqualTo(("a", false, true)), id);
            Assert.That(Kinds(lobby.Links[id]), Is.Empty, id);
        }
        int sent = lobby.Sent.Count;
        Pass(lobby, 1);
        foreach (var id in Bcd)
        {
            var l = lobby.Links[id];
            var r = l.Room!;
            Assert.That(r.Find("a"), Is.Null, id);
            Assert.That((r.HostId, r.Migrating, r.Epoch, r.MapId), Is.EqualTo(((string?)null, true, 1, M1)), id);
            Assert.That(r.Members.ToDictionary(m => m.Id, m => m.Spot), Is.EqualTo(spots), id);
            var n = Notes(l, LinkNoteKind.Migrating).Single();
            Assert.That((n.MemberId, n.Name), Is.EqualTo(("a", "A")), id);
            Assert.That(Kinds(l), Is.EqualTo(new[] { LinkNoteKind.Migrating }), id);
            Assert.That(l.IsHost, Is.False, id);
        }
        Assert.That(lobby.Sent.Count, Is.EqualTo(sent), "确认那一刻（也是报还在的时刻）不再报");
    }

    [Test(Description = "B11-03 房主的任何消息都算还在（动作、快照）；别的成员的消息不算：从房主最后一条消息起算 8 秒")]
    public void Any_host_message_counts_as_alive()
    {
        var lobby = Four();
        Pass(lobby, 5000);
        lobby.Blocked.Add(("a", "b")); // a 发给 b 的点对点都丢，房间数据照常
        var b = lobby.Links["b"];
        Pass(lobby, 2000);
        lobby.Queue("b", l => l.Message("a", "T"));
        lobby.Run();
        Pass(lobby, Silence - 1000);
        lobby.Queue("b", l => l.Message("c", "T")); // 别人的不算
        lobby.Run();
        Pass(lobby, 999);
        Assert.That(b.Room!.Migrating, Is.False, "差 1 毫秒");
        Pass(lobby, 1);
        Assert.That(b.Room!.Migrating, "动作后满 8 秒");

        // 房主写的快照也算
        var lobby2 = Four();
        Pass(lobby2, 5000);
        lobby2.Blocked.Add(("a", "b"));
        var b2 = lobby2.Links["b"];
        Pass(lobby2, 2000);
        lobby2.Links["a"].SetMode(FishingMode.Wade);
        lobby2.Run();
        Assert.That(b2.Room!.Find("a")!.Mode, Is.EqualTo(FishingMode.Wade), "快照到了");
        Pass(lobby2, Silence - 1);
        Assert.That(b2.Room!.Migrating, Is.False, "差 1 毫秒");
        Pass(lobby2, 1);
        Assert.That(b2.Room!.Migrating);
    }

    [Test(Description = "B11-04 房主断线迁移上限 120 秒：确认后差 1 毫秒仍在迁移、不报还在；满 120 秒迁移失败一次、离开房间、房间结束")]
    public void Host_lost_migration_times_out_at_120s()
    {
        var lobby = HostCutAt5s();
        Pass(lobby, Silence);
        var rooms = Bcd.ToDictionary(id => id, id => lobby.Links[id].Room!);
        lobby.ClearNotes();
        int sent = lobby.Sent.Count;
        Pass(lobby, HostLost - 1);
        foreach (var id in Bcd)
        {
            Assert.That(lobby.Links[id].Room?.Migrating, Is.True, id);
            Assert.That(Kinds(lobby.Links[id]), Is.Empty, id);
        }
        Assert.That(lobby.Sent.Count, Is.EqualTo(sent), "迁移中不报还在");
        Pass(lobby, 1);
        foreach (var id in Bcd)
        {
            Assert.That(lobby.Links[id].Room, Is.Null, id);
            Assert.That(rooms[id].Ended, id);
            Assert.That(Kinds(lobby.Links[id]), Is.EqualTo(new[] { LinkNoteKind.MigrationFailed }), id);
        }
        Assert.That(lobby.Members, Is.EqualTo(new[] { "a" }), "b、c、d 都离开了服务的房间");
        Pass(lobby, 1000);
        foreach (var id in Bcd) Assert.That(Notes(lobby.Links[id], LinkNoteKind.MigrationFailed).Count(), Is.EqualTo(1), $"{id} 只失败一次");
    }

    [TestCase(true, Description = "B11-05 服务报房主掉线：迁移上限 120 秒（差 1 毫秒还在迁移，满了失败）")]
    [TestCase(false, Description = "B11-05 服务报房主正常离开：迁移上限仍 10 秒（差 1 毫秒还在迁移，满了失败）")]
    public void Timeout_depends_on_the_cause(bool dropped)
    {
        var lobby = Four();
        lobby.Now = 50_000;
        var c = lobby.Links["c"];
        lobby.Members.Remove("a");
        c.MemberLeft("a", dropped); // 所有者一直没换过来
        long limit = dropped ? HostLost : RoomLink.MigrationTimeoutMs;
        lobby.Now += limit - 1;
        c.Tick();
        Assert.That(c.Room?.Migrating, Is.True);
        Assert.That(Notes(c, LinkNoteKind.MigrationFailed), Is.Empty);
        lobby.Now += 1;
        c.Tick();
        Assert.That(c.Room, Is.Null);
        Assert.That(Notes(c, LinkNoteKind.MigrationFailed).Count(), Is.EqualTo(1));
        Assert.That(c.Out.Select(o => o.Op), Is.EqualTo(new[] { LinkOp.Leave }));
    }

    [TestCase(false, true, Description = "B11-06 确认失联后第 89 秒服务换所有者给 C（先到离开，报掉线）：C 接任、代次 2、地图落点不变，不失败")]
    [TestCase(true, true, Description = "B11-06 确认失联后第 89 秒服务换所有者给 C（先到所有者变了，报掉线）：C 接任、代次 2、地图落点不变，不失败")]
    [TestCase(false, false, Description = "B11-06 确认失联后第 89 秒服务换所有者给 C（先到离开，报正常离开）：C 接任、代次 2、地图落点不变，不失败")]
    [TestCase(true, false, Description = "B11-06 确认失联后第 89 秒服务换所有者给 C（先到所有者变了，报正常离开）：C 接任、代次 2、地图落点不变，不失败")]
    public void Owner_handover_within_the_wait(bool ownerFirst, bool dropped)
    {
        var lobby = HostCutAt5s();
        lobby.OwnerFirst = ownerFirst;
        var spots = lobby.Links["b"].Room!.Members.Where(m => m.Id != "a").ToDictionary(m => m.Id, m => m.Spot);
        Pass(lobby, Silence + 15_000); // 确认后 15 秒：过了以前的 10 秒
        foreach (var id in Bcd) Assert.That((lobby.Links[id].Room?.Migrating, Notes(lobby.Links[id], LinkNoteKind.MigrationFailed).Count()), Is.EqualTo(((bool?)true, 0)), id);
        PassTo(lobby, 5000 + 89_000);
        lobby.NextOwner = "c"; // 不是加入最早的 b：听服务的
        lobby.Remove("a", dropped);
        lobby.Run();
        AssertConverged(lobby);
        foreach (var id in Bcd)
        {
            var l = lobby.Links[id];
            var r = l.Room!;
            Assert.That((r.HostId, r.Epoch, r.Migrating, r.MapId), Is.EqualTo(("c", 2, false, M1)), id);
            Assert.That(r.Members.ToDictionary(m => m.Id, m => m.Spot), Is.EqualTo(spots), id);
            Assert.That(Kinds(l), Is.EqualTo(new[] { LinkNoteKind.Migrating, LinkNoteKind.NewHost }), id);
            Assert.That(Notes(l, LinkNoteKind.NewHost).Single().Name, Is.EqualTo("C"), id);
        }
        Assert.That(lobby.Links["c"].IsHost && !lobby.Links["b"].IsHost && !lobby.Links["d"].IsHost);
        // 接任以后一直好好的：不失败、新房主不判自己失联、成员不判新房主失联
        lobby.ClearNotes();
        Pass(lobby, HostLost);
        AssertConverged(lobby);
        Assert.That(lobby.Links.Values.SelectMany(Kinds), Is.Empty);
        Assert.That(lobby.Members, Is.EqualTo(new[] { "b", "c", "d" }));
    }

    [Test(Description = "B11-07 等待中选位、切图、换模式都回迁移中、什么都不发；离开只发一条离开；之后迟到的所有者变更、新快照、计时都不把人拉回")]
    public void Waiting_refuses_but_leaving_is_final()
    {
        var lobby = HostCutAt5s();
        Pass(lobby, Silence);
        var b = lobby.Links["b"];
        b.Notes.Clear();
        var p = FreeShorePoint(b.Room!);
        Assert.That(b.Place(p), Is.EqualTo((RoomResult.Migrating, (PlaceResult?)PlaceResult.NoRoom)));
        Assert.That(b.SwitchMap(M2), Is.EqualTo(RoomResult.Migrating));
        Assert.That(b.SetMode(FishingMode.Wade), Is.EqualTo(RoomResult.Migrating));
        Assert.That(b.Out, Is.Empty);
        Assert.That(b.Room!.MapId, Is.EqualTo(M1));
        b.Leave();
        Assert.That(b.Room, Is.Null);
        Assert.That(b.Out.Select(o => o.Op), Is.EqualTo(new[] { LinkOp.Leave }));
        lobby.Run();
        // 迟到的：服务说所有者是 b、新代次快照里还有 b、服务报房主掉线、走过 120 秒
        b.OwnerChanged("b");
        b.LobbyData(SnapOf(2, "b", 1, ("b", p), ("c", null), ("d", null)));
        b.MemberLeft("a", true);
        b.Message("c", "K");
        lobby.Now += HostLost;
        b.Tick();
        Assert.That(b.Room, Is.Null);
        Assert.That(b.Notes, Is.Empty);
        Assert.That(b.Out, Is.Empty);
        // 其他人照常：c 接任，房里没有 b
        lobby.NextOwner = "c";
        lobby.Remove("a", true);
        lobby.Run();
        Assert.That(lobby.Links["c"].IsHost);
        Assert.That(lobby.Links["c"].Room!.Members.Select(m => m.Id), Is.EquivalentTo(new[] { "c", "d" }));
        AssertConverged(lobby);
    }

    [Test(Description = "B11-08 各成员确认时刻不同：b 先迁移、c、d 晚 2 秒；其间 c 的请求发给房主没有回音；都确认后换所有者给 d，3 份镜像一致")]
    public void Members_confirm_at_different_times()
    {
        var lobby = Four();
        Pass(lobby, 5000);
        lobby.Blocked.Add(("a", "b")); // b 先收不到 a（a 第 5 秒的房主在已到）
        Pass(lobby, 2000);             // a 第 7 秒的房主在 c、d 收到了
        lobby.Cut.Add("a");
        lobby.ClearNotes();
        PassTo(lobby, 13_000);
        var b = lobby.Links["b"];
        var c = lobby.Links["c"];
        Assert.That(b.Room!.Migrating);
        Assert.That(c.Room!.Migrating || lobby.Links["d"].Room!.Migrating, Is.False);
        c.Place(FreeShorePoint(c.Room));
        lobby.Run();
        Assert.That(Notes(c, LinkNoteKind.PlaceResult), Is.Empty, "房主断了，不回");
        PassTo(lobby, 14_999);
        Assert.That(c.Room.Migrating || lobby.Links["d"].Room!.Migrating, Is.False, "c、d 从第 7 秒起算，差 1 毫秒");
        Pass(lobby, 1);
        Assert.That(c.Room.Migrating && lobby.Links["d"].Room!.Migrating);
        foreach (var id in Bcd) Assert.That(Notes(lobby.Links[id], LinkNoteKind.Migrating).Count(), Is.EqualTo(1), id);
        lobby.NextOwner = "d";
        lobby.Remove("a", false);
        lobby.Run();
        AssertConverged(lobby);
        Assert.That((b.Room!.HostId, b.Room.Epoch), Is.EqualTo(("d", 2)));
    }

    [Test(Description = "B11-09 有人先收到所有者变更：c 立即接任发新代次，b、d 还没确认就按新快照换房主，之后不再判失联、不出房主已离开")]
    public void Someone_hears_the_owner_change_first()
    {
        var lobby = HostCutAt5s();
        Pass(lobby, 3000); // 谁都还没确认
        lobby.Members.Remove("a");
        lobby.Owner = "c";
        lobby.Queue("c", l => l.OwnerChanged("c"));
        lobby.Run();
        var c = lobby.Links["c"];
        Assert.That(c.IsHost);
        Assert.That(Kinds(c), Is.EqualTo(new[] { LinkNoteKind.Migrating, LinkNoteKind.NewHost }));
        foreach (var id in new[] { "b", "d" })
        {
            var l = lobby.Links[id];
            Assert.That((l.Room!.HostId, l.Room.Epoch, l.Room.Migrating), Is.EqualTo(("c", 2, false)), id);
            Assert.That(Kinds(l), Is.EqualTo(new[] { LinkNoteKind.NewHost }), id);
        }
        foreach (var id in new[] { "b", "d" }) lobby.Queue(id, l => l.OwnerChanged("c"));
        lobby.Run();
        Pass(lobby, Silence * 2);
        foreach (var id in new[] { "b", "d" }) lobby.Queue(id, l => l.MemberLeft("a", true));
        lobby.Run();
        AssertConverged(lobby);
        foreach (var id in new[] { "b", "d" })
        {
            Assert.That(lobby.Links[id].Room!.Migrating, Is.False, id);
            Assert.That(Notes(lobby.Links[id], LinkNoteKind.Migrating), Is.Empty, id);
        }
    }

    [Test(Description = "B11-10 房主只和 c 不通（双向）：a 确认 c 断线、c 确认 a 失联；a 不带 c 的快照到了 c 按连接中断回单机；b、d 房主仍是 a、不迁移")]
    public void Host_cut_off_from_one_member_both_ways()
    {
        var lobby = Four();
        Pass(lobby, 5000);
        lobby.Blocked.Add(("a", "c"));
        lobby.Blocked.Add(("c", "a"));
        lobby.ClearNotes();
        Pass(lobby, Silence - 1);
        Assert.That(lobby.Links["c"].Room!.Migrating, Is.False);
        Assert.That(lobby.Links["a"].Room!.Find("c"), Is.Not.Null);
        Pass(lobby, 1);
        var c = lobby.Links["c"];
        Assert.That(c.Room, Is.Null);
        Assert.That(Kinds(c), Is.EqualTo(new[] { LinkNoteKind.Migrating, LinkNoteKind.SelfRemoved }), "不出 A 已重新加入、已成为房主");
        Assert.That(lobby.Members, Is.EqualTo(new[] { "a", "b", "d" }), "c 离开了服务的房间");
        foreach (var id in new[] { "b", "d" })
        {
            var l = lobby.Links[id];
            Assert.That((l.Room!.HostId, l.Room.Epoch, l.Room.Migrating), Is.EqualTo(("a", 1, false)), id);
            Assert.That(Kinds(l), Is.EqualTo(new[] { LinkNoteKind.MemberGone }), id);
        }
        AssertConverged(lobby);
    }

    [Test(Description = "B11-11 c 收不到 a、a 收得到 c：c 满 8 秒进迁移、不再报还在；带着 c 的同代次快照 c 不认；a 在 c 停报后满 8 秒移除 c，c 按连接中断回单机")]
    public void Host_cut_off_from_one_member_one_way()
    {
        var lobby = Four();
        Pass(lobby, 5000);
        lobby.Blocked.Add(("a", "c"));
        Pass(lobby, Silence); // 13000：c 确认；c 最后一次报还在是第 11 秒
        var a = lobby.Links["a"];
        var c = lobby.Links["c"];
        Assert.That(c.Room!.Migrating);
        lobby.ClearNotes();
        // b 选位，a 发新快照（还带着 c）
        lobby.Links["b"].Place(FreeShorePoint(a.Room!));
        lobby.Run();
        Assert.That(Notes(lobby.Links["b"], LinkNoteKind.PlaceResult).Single().Place, Is.EqualTo(PlaceResult.Placed));
        Assert.That((c.Room!.Migrating, c.Room.HostId, c.Room.Find("a")), Is.EqualTo((true, (string?)null, (RoomMember?)null)));
        Assert.That(Kinds(c), Is.Empty, "不出 A 已重新加入");
        PassTo(lobby, 18_999);
        Assert.That(a.Room!.Find("c"), Is.Not.Null, "a 从 c 第 11 秒那条起算，差 1 毫秒");
        Assert.That(c.Room!.Migrating);
        Pass(lobby, 1);
        Assert.That(a.Room!.Find("c"), Is.Null);
        Assert.That(c.Room, Is.Null);
        Assert.That(Kinds(c), Is.EqualTo(new[] { LinkNoteKind.SelfRemoved }));
        foreach (var id in new[] { "b", "d" })
            Assert.That((lobby.Links[id].Room!.HostId, lobby.Links[id].Room!.Migrating), Is.EqualTo(("a", false)), id);
        AssertConverged(lobby);
    }

    [Test(Description = "B11-12 迁移中：旧代次、同代次（带着本人）的快照都不认；新代次认、迁移结束")]
    public void Snapshots_while_waiting()
    {
        var lobby = Four();
        var c = lobby.Links["c"];
        var r = c.Room!;
        var spot = (string id) => r.Find(id)?.Spot;
        lobby.Members.Remove("a");
        c.MemberLeft("a", true);
        c.Notes.Clear();
        var layout = Layout(r);
        c.LobbyData(SnapOf(1, "a", 99, ("a", spot("a")), ("b", spot("b")), ("c", spot("c")), ("d", spot("d"))));
        c.LobbyData(SnapOf(0, "b", 100, ("b", spot("b")), ("c", spot("c")), ("d", spot("d"))));
        Assert.That(Layout(c.Room!), Is.EqualTo(layout));
        Assert.That(c.Room!.Migrating);
        Assert.That(c.Notes, Is.Empty);
        c.LobbyData(SnapOf(2, "b", 1, ("b", spot("b")), ("c", spot("c")), ("d", spot("d"))));
        Assert.That((c.Room!.HostId, c.Room.Epoch, c.Room.Migrating), Is.EqualTo(("b", 2, false)));
        Assert.That(Notes(c, LinkNoteKind.NewHost).Single().Name, Is.EqualTo("B"));
    }

    [Test(Description = "B11-13 迁移中旧房主的房主在、动作、收获、断线通知都不认：不提示、不改镜像、仍在迁移")]
    public void Old_host_messages_are_ignored_while_waiting()
    {
        var lobby = HostCutAt5s();
        Pass(lobby, Silence);
        var c = lobby.Links["c"];
        c.Notes.Clear();
        var layout = Layout(c.Room!);
        foreach (var m in new[] { "K", "T", "C|a-x-1|1|TMP_F001|80", "D|b|B" }) c.Message("a", m);
        Assert.That(c.Notes, Is.Empty);
        Assert.That(c.Out, Is.Empty);
        Assert.That(Layout(c.Room!), Is.EqualTo(layout));
        Assert.That(c.Room!.Migrating);
    }

    [Test(Description = "B11-14 确认失联、换房主以后旧房主回来：是成员、次序最大、有落点；房主仍是 C、代次 2；别人出 A 已重新加入")]
    public void Old_host_returns_as_a_member_after_loss()
    {
        var lobby = HostCutAt5s();
        Pass(lobby, Silence);
        lobby.NextOwner = "c";
        lobby.Remove("a", true);
        lobby.Run();
        lobby.Cut.Remove("a");
        lobby.ClearNotes();
        var a = lobby.Enter("a");
        Assert.That(a.IsHost, Is.False);
        var host = lobby.Links["c"].Room!;
        Assert.That((host.HostId, host.Epoch), Is.EqualTo(("c", 2)));
        var back = host.Find("a")!;
        Assert.That(back.JoinOrder, Is.EqualTo(host.Members.Max(m => m.JoinOrder)));
        Assert.That(back.Spot, Is.Not.Null);
        foreach (var id in Bcd) Assert.That(Notes(lobby.Links[id], LinkNoteKind.Rejoined).Single().Name, Is.EqualTo("A"), id);
        AssertConverged(lobby);
    }

    [Test(Description = "B11-15 只剩 1 名成员：b 确认 a 失联，服务把所有者给 b，b 当房主、代次 2")]
    public void Last_member_takes_over()
    {
        var lobby = HostCutAt5s("a", "b");
        Pass(lobby, Silence);
        var b = lobby.Links["b"];
        Assert.That(b.Room!.Migrating);
        Assert.That(b.Room.Members.Select(m => m.Id), Is.EqualTo(new[] { "b" }));
        lobby.Remove("a", true);
        lobby.Run();
        Assert.That(b.IsHost);
        Assert.That((b.Room!.HostId, b.Room.Epoch, b.Room.Members.Count), Is.EqualTo(("b", 2, 1)));
    }

    [Test(Description = "B11-16 不该判的时候不判：还没进到房间里的人不判房主失联；建房的房主不判自己")]
    public void Only_settled_members_judge_the_host()
    {
        var lobby = Four("a", "b");
        var e = Solo("e", () => lobby.Now);
        e.Entered("a", new[] { "a", "b", "e" }, Ver, lobby.Data["room"], NoProfiles, M1, null);
        var a = lobby.Links["a"];
        for (int i = 0; i < 30; i++)
        {
            lobby.Now += 1000;
            e.Tick();
            a.Tick();
        }
        Assert.That(e.Room!.Migrating, Is.False);
        Assert.That(e.Room.HostId, Is.EqualTo("a"));
        Assert.That(Kinds(e), Is.Empty);
        Assert.That(e.Out.Where(o => o.Op != LinkOp.SetMemberData).Select(o => o.Text[0]).Distinct(), Is.EqualTo(new[] { 'J' }));
        Assert.That((a.IsHost, a.Room!.HostId, a.Room.Migrating), Is.EqualTo((true, "a", false)));
        Assert.That(Notes(a, LinkNoteKind.Migrating), Is.Empty);
    }

    [Test(Description = "B11-17 新房主再断网：从新房主最后一条消息起算，差 1 毫秒不迁移、满 8 秒 b、d 迁移；d 接任、代次 3")]
    public void Second_host_loss()
    {
        var lobby = HostCutAt5s();
        Pass(lobby, Silence); // 13000
        lobby.NextOwner = "c";
        lobby.Remove("a", true);
        lobby.Run();
        Assert.That(lobby.Links["c"].IsHost);
        PassTo(lobby, 16_000); // c 第 14、16 秒报房主在
        lobby.Cut.Add("c");
        lobby.ClearNotes();
        Pass(lobby, Silence - 1);
        foreach (var id in new[] { "b", "d" }) Assert.That(lobby.Links[id].Room!.Migrating, Is.False, id);
        Pass(lobby, 1);
        foreach (var id in new[] { "b", "d" })
        {
            Assert.That(lobby.Links[id].Room!.Migrating, id);
            Assert.That(Notes(lobby.Links[id], LinkNoteKind.Migrating).Single().Name, Is.EqualTo("C"), id);
        }
        lobby.NextOwner = "d";
        lobby.Remove("c", true);
        lobby.Run();
        AssertConverged(lobby);
        Assert.That((lobby.Links["b"].Room!.HostId, lobby.Links["b"].Room!.Epoch), Is.EqualTo(("d", 3)));
    }

    [Test(Description = "B11-18 确认失联后服务才报房主正常离开：不再提示房主已离开，上限仍按确认时起算 120 秒，不缩回 10 秒")]
    public void Late_leave_does_not_shorten_the_wait()
    {
        var lobby = HostCutAt5s();
        Pass(lobby, Silence); // 13000 确认
        var b = lobby.Links["b"];
        b.Notes.Clear();
        PassTo(lobby, 18_000);
        b.MemberLeft("a", false);
        Assert.That(Kinds(b), Is.Empty);
        PassTo(lobby, 28_000 + 1000);
        Assert.That(b.Room?.Migrating, Is.True, "报离开后 11 秒");
        PassTo(lobby, 13_000 + HostLost - 1);
        Assert.That(b.Room?.Migrating, Is.True);
        Pass(lobby, 1);
        Assert.That(b.Room, Is.Null);
        Assert.That(Kinds(b), Is.EqualTo(new[] { LinkNoteKind.MigrationFailed }));
    }
}
