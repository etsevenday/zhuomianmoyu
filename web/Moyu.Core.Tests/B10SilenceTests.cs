using Moyu.Core.Rooms;
using Moyu.Core.Scene;

namespace Moyu.Core.Tests;

/// <summary>
/// B10 用例表里"断网的成员"那几条（B10-33 起）：Steam 要约 97 秒才把断网的人移出房间、报的还是"离开"（B10-M7 实测），
/// 所以成员定时给房主报"还在"，房主太久没消息就自己确认断线。用 B9 的假房间服务，Cut 表示断了网但服务那边还挂着名。
/// </summary>
public partial class B9CaseTests
{
    private const long Beat = RoomLink.BeatMs;
    private const long Silence = RoomLink.SilenceMs;

    /// <summary>过 ms 毫秒：每秒一跳，断了网的人不跳。</summary>
    private static void Pass(Lobby lobby, long ms)
    {
        long end = lobby.Now + ms;
        while (lobby.Now < end)
        {
            lobby.Now = Math.Min(end, lobby.Now + 1000);
            foreach (var id in lobby.Members.Where(m => !lobby.Cut.Contains(m)).ToList()) lobby.Links[id].Tick();
            lobby.Run();
        }
    }

    private static int Beats(Lobby lobby, string from, string to, string text = "H") =>
        lobby.Sent.Count(s => s.From == from && s.To == to && s.Text == text);

    [Test(Description = "B10-33 成员每 2 秒给房主报一次还在：只发给房主，房主自己不发；差 1 毫秒不发")]
    public void Members_beat_to_the_host()
    {
        var lobby = Four();
        lobby.Now = 1000;
        lobby.Tick();
        foreach (var id in new[] { "b", "c", "d" }) Assert.That(Beats(lobby, id, "a"), Is.EqualTo(1), id);
        Assert.That(lobby.Sent.Where(s => s.Text == "H").Select(s => s.To).Distinct(), Is.EqualTo(new[] { "a" }));
        // B11 起房主给成员报"房主在"（K，见 B11-01），但不报"还在"
        Assert.That(lobby.Sent.Where(s => s.From == "a" && s.Text == "H"), Is.Empty, "房主不报还在");
        lobby.Now += Beat - 1;
        lobby.Tick();
        Assert.That(Beats(lobby, "b", "a"), Is.EqualTo(1), "差 1 毫秒");
        lobby.Now += 1;
        lobby.Tick();
        Assert.That(Beats(lobby, "b", "a"), Is.EqualTo(2));
        Assert.That(lobby.Links.Values.SelectMany(l => l.Notes).Where(n => n.Kind != LinkNoteKind.Changed), Is.Empty, "报还在不出任何提示");
    }

    [Test(Description = "B10-34 成员断网：差 1 毫秒到 8 秒还在；到 8 秒房主移除、位置马上能选，房主和别人各提示一次已断线；地图、代次、别人落点不变；服务迟到的离开不再提示、不再发快照")]
    public void Silent_member_is_dropped_after_the_threshold()
    {
        var lobby = Four();
        var a = lobby.Links["a"];
        var host = a.Room!;
        var bSpot = host.Find("b")!.Spot!.Value;
        var others = host.Members.Where(m => m.Id != "b").ToDictionary(m => m.Id, m => m.Spot);
        Pass(lobby, 5000);
        lobby.Cut.Add("b"); // b 最后一次报还在是第 5 秒
        lobby.ClearNotes();
        Pass(lobby, Silence - 1);
        Assert.That(host.Find("b"), Is.Not.Null, "差 1 毫秒");
        Assert.That(lobby.Links.Values.SelectMany(l => l.Notes).Where(n => n.Kind == LinkNoteKind.MemberGone), Is.Empty);
        Pass(lobby, 1);
        Assert.That(host.Find("b"), Is.Null);
        foreach (var id in new[] { "a", "c", "d" })
        {
            var gone = Notes(lobby.Links[id], LinkNoteKind.MemberGone).Single();
            Assert.That((gone.MemberId, gone.Name), Is.EqualTo(("b", "B")), id);
            var r = lobby.Links[id].Room!;
            Assert.That(r.Find("b"), Is.Null, id);
            Assert.That((r.HostId, r.Epoch, r.MapId, r.Migrating), Is.EqualTo(("a", 1, M1, false)), id);
            Assert.That(r.Members.ToDictionary(m => m.Id, m => m.Spot), Is.EqualTo(others), id);
        }
        Assert.That(lobby.Sent.Where(s => s.Text.StartsWith("D|")).Select(s => (s.From, s.To, s.Text)),
            Is.EquivalentTo(new[] { ("a", "b", "D|b|B"), ("a", "c", "D|b|B"), ("a", "d", "D|b|B") }), "告诉房里每个人一次");
        // b 的原位马上能被 c 选到
        lobby.Links["c"].Place(bSpot);
        lobby.Run();
        Assert.That(host.Find("c")!.Spot, Is.EqualTo(bSpot));
        // 服务很久以后才报 b 离开：没有第二句，房主不再发快照
        var snapshot = lobby.Data["room"];
        Pass(lobby, 90_000);
        lobby.Remove("b", dropped: false);
        lobby.Run();
        foreach (var id in new[] { "a", "c", "d" }) Assert.That(Notes(lobby.Links[id], LinkNoteKind.MemberGone).Count(), Is.EqualTo(1), id);
        Assert.That(lobby.Data["room"], Is.EqualTo(snapshot));
        Assert.That(lobby.Members, Is.EqualTo(new[] { "a", "c", "d" }), "一直报还在的人不会被移除");
        AssertConverged(lobby);
    }

    [Test(Description = "B10-35 任何消息都算还在：只发动作、只发选位请求的成员不算断线；停了以后从最后一条消息起算 8 秒")]
    public void Any_message_counts_as_alive()
    {
        var lobby = Four();
        var host = lobby.Links["a"].Room!;
        lobby.Cut.Add("b");
        lobby.Cut.Add("c");
        Pass(lobby, Silence - 1000);
        // b、c 的"还在"都没到，但动作、请求到了
        lobby.Queue("a", l => l.Message("b", "T"));
        lobby.Queue("a", l => l.Message("c", $"Q|1|1|{M1}|mode|Fly"));
        lobby.Run();
        Pass(lobby, Silence - 1);
        Assert.That(host.Members.Select(m => m.Id), Is.EquivalentTo(new[] { "a", "b", "c", "d" }));
        Pass(lobby, 1);
        Assert.That(host.Members.Select(m => m.Id), Is.EquivalentTo(new[] { "a", "d" }));
        Assert.That(Notes(lobby.Links["d"], LinkNoteKind.MemberGone).Select(n => n.Name), Is.EquivalentTo(new[] { "B", "C" }));
    }

    [Test(Description = "B10-36 断线的人回来时服务那边还挂着名（不报进房、资料没变也不报）：靠他发的我来了进房，算新加入、次序最大、重新安排位置，别人得到已重新加入；进房后改报还在")]
    public void Dropped_member_comes_back_while_still_listed()
    {
        var lobby = Four();
        var a = lobby.Links["a"];
        var host = a.Room!;
        lobby.Cut.Add("b");
        Pass(lobby, Silence);
        Assert.That(host.Find("b"), Is.Null);
        lobby.ClearNotes();
        // b 网络恢复、重新进房：服务只把结果告诉 b 自己
        lobby.Cut.Remove("b");
        var b = lobby.Make("b");
        var members = lobby.Members.ToList();
        var profiles = new Dictionary<string, string>(lobby.MemberData);
        b.Entered("a", members, lobby.Data["ver"], lobby.Data["room"], profiles, M1, null);
        b.Out.Clear(); // 资料和上次一样，服务不会再报给别人
        Assert.That(host.Find("b"), Is.Null, "光进服务的房间，房主不知道");
        Assert.That(b.Room!.Find("b"), Is.Null);
        lobby.Sent.Clear();
        Pass(lobby, 1000);
        Assert.That(lobby.Sent.Where(s => s.From == "b").Select(s => (s.To, s.Text)), Is.EqualTo(new[] { ("a", "J|" + RoomWire.Profile(new MemberProfile { Name = "B", Mode = FishingMode.Lure })) }));
        var back = host.Find("b")!;
        Assert.That(back.JoinOrder, Is.EqualTo(host.Members.Max(m => m.JoinOrder)));
        Assert.That(back.Spot, Is.Not.Null);
        Assert.That(back.Name, Is.EqualTo("B"));
        foreach (var id in new[] { "a", "c", "d" }) Assert.That(Notes(lobby.Links[id], LinkNoteKind.Rejoined).Single().Name, Is.EqualTo("B"), id);
        Assert.That(Notes(b, LinkNoteKind.Joined).Count(), Is.EqualTo(1));
        AssertConverged(lobby);
        // 进房以后报的是还在，房主不会再把他当断线
        lobby.Sent.Clear();
        Pass(lobby, Silence * 2);
        Assert.That(lobby.Sent.Where(s => s.From == "b").Select(s => s.Text).Distinct(), Is.EqualTo(new[] { "H" }));
        Assert.That(host.Find("b"), Is.Not.Null);
        // 这样回来的人以后换装，房主照样认
        a.MemberData("b", ProfileOf("B", "CHAR_X"));
        Assert.That(host.Find("b")!.Character, Is.EqualTo("CHAR_X"));
    }

    [Test(Description = "B10-44 好友动作：房里别人发来的出一条好友动作；不在房里的人、本人自己的不出")]
    public void Friend_act_only_from_roommates()
    {
        var lobby = Four();
        var c = lobby.Links["c"];
        c.Message("b", "T");
        Assert.That(c.Notes.Select(n => (n.Kind, n.MemberId, n.Name)), Is.EqualTo(new[] { (LinkNoteKind.FriendAct, (string?)"b", "B") }));
        c.Notes.Clear();
        c.Message("x", "T");
        c.Message("c", "T");
        Assert.That(c.Notes, Is.Empty);
    }

    [Test(Description = "B10-37 我来了的反例：成员收到不理；资料读不懂不理；已经在房里的人发来不重复加、不改次序；房间满了（B13 起 5 人）不加")]
    public void Hello_is_only_for_the_host_and_newcomers()
    {
        var lobby = Four("a", "b", "c", "d");
        var a = lobby.Links["a"];
        var host = a.Room!;
        var hello = "J|" + ProfileOf("E");
        var layout = Layout(host);
        lobby.Links["c"].Message("e", hello);
        Assert.That(lobby.Links["c"].Room!.Find("e"), Is.Null, "成员不理");
        Assert.That(lobby.Links["c"].Out, Is.Empty);
        a.Message("e", "J|P1|坏的");
        a.Message("e", "J|");
        Assert.That(Layout(host), Is.EqualTo(layout), "读不懂");
        a.Message("b", "J|" + ProfileOf("改名"));
        Assert.That(Layout(host), Is.EqualTo(layout));
        Assert.That(host.Find("b")!.Name, Is.EqualTo("B"), "在房里的人资料走成员数据，不走这条");
        Assert.That(a.Out, Is.Empty);
        a.Message("e", hello);
        Assert.That(host.Find("e")!.Name, Is.EqualTo("E"));
        Assert.That(a.Out.Select(o => o.Op), Is.EqualTo(new[] { LinkOp.SetLobbyData }));
        a.Message("f", "J|" + ProfileOf("F"));
        Assert.That(host.Find("f"), Is.Null, "满了");
        Assert.That(host.Members.Count, Is.EqualTo(Room.Capacity));
        // 靠"我来了"进来的人也从进来那一刻起算
        lobby.Now = Silence - 1;
        a.Tick();
        Assert.That(host.Find("e"), Is.Not.Null);
        lobby.Now = Silence;
        a.Tick();
        Assert.That(host.Find("e"), Is.Null);
    }

    [Test(Description = "B10-38 新房主从接任那一刻起算：接任后差 1 毫秒到 8 秒不移除断网的成员，到 8 秒移除；一直报还在的留着，而且改报给新房主")]
    public void New_host_starts_counting_at_takeover()
    {
        var lobby = Four();
        Pass(lobby, 60_000);
        lobby.Cut.Add("c");
        Pass(lobby, 3000);
        lobby.NextOwner = "b";
        lobby.Remove("a", dropped: true);
        lobby.Run();
        var b = lobby.Links["b"];
        Assert.That(b.IsHost);
        lobby.ClearNotes();
        lobby.Sent.Clear();
        Pass(lobby, Silence - 1);
        Assert.That(b.Room!.Find("c"), Is.Not.Null, "差 1 毫秒");
        Pass(lobby, 1);
        Assert.That(b.Room!.Members.Select(m => m.Id), Is.EquivalentTo(new[] { "b", "d" }));
        Assert.That(Notes(b, LinkNoteKind.MemberGone).Single().Name, Is.EqualTo("C"));
        Assert.That(Notes(lobby.Links["d"], LinkNoteKind.MemberGone).Single().Name, Is.EqualTo("C"));
        Assert.That(lobby.Sent.Where(s => s.Text == "H").Select(s => (s.From, s.To)).Distinct(), Is.EqualTo(new[] { ("d", "b") }));
    }

    [Test(Description = "B10-39 断线通知的反例：不是房主发的不认；说的是本人不认；格式不全不认；房主自己收到不认；快照先到、镜像里已经没有这个人时照样提示一次，名字用通知里的")]
    public void Drop_notice_is_only_from_the_host()
    {
        var lobby = Four();
        var c = lobby.Links["c"];
        c.Message("d", "D|b|B");
        c.Message("a", "D|c|C");
        c.Message("a", "D|b");
        lobby.Links["a"].Message("c", "D|b|B");
        Assert.That(c.Room!.Members.Select(m => m.Id), Is.EquivalentTo(new[] { "a", "b", "c", "d" }));
        Assert.That(lobby.Links["a"].Room!.Find("b"), Is.Not.Null);
        Assert.That(c.Notes.Concat(lobby.Links["a"].Notes), Is.Empty);
        Assert.That(c.Out.Concat(lobby.Links["a"].Out), Is.Empty);
        // 通知比快照先到：先从镜像里移掉
        c.Message("a", "D|b|B");
        Assert.That(c.Room!.Find("b"), Is.Null);
        Assert.That(c.Notes.Select(n => (n.Kind, n.MemberId, n.Name)), Is.EqualTo(new[] { (LinkNoteKind.Changed, (string?)null, ""), (LinkNoteKind.MemberGone, "b", "B") }));
        // 快照先到（镜像里已经没有 d）：只提示，名字带转义
        c.Notes.Clear();
        c.MemberLeft("d", false);
        c.Notes.Clear();
        c.Message("a", "D|d|%E5%B0%8F%7C%E4%B8%81");
        Assert.That(c.Notes.Select(n => (n.Kind, n.MemberId, n.Name)), Is.EqualTo(new[] { (LinkNoteKind.MemberGone, (string?)"d", "小|丁") }));
    }

    [Test(Description = "B10-40 断线通知里的编号和名字带竖线也不串：房主发出的通知别人读得回来")]
    public void Drop_notice_escapes_id_and_name()
    {
        var lobby = new Lobby();
        lobby.Enter("a");
        lobby.Links["x|y"] = new RoomLink(Maps, "x|y", Ver, new MemberProfile { Name = "小|丁" }, () => lobby.Now, "n9");
        lobby.Enter("x|y");
        lobby.Enter("c");
        lobby.ClearNotes();
        lobby.Cut.Add("x|y");
        Pass(lobby, Silence);
        var gone = Notes(lobby.Links["c"], LinkNoteKind.MemberGone).Single();
        Assert.That((gone.MemberId, gone.Name), Is.EqualTo(("x|y", "小|丁")));
        Assert.That(lobby.Links["c"].Room!.Find("x|y"), Is.Null);
    }

    [Test(Description = "B10-41 被确认断线的人后来当不了幽灵：收到断线通知的成员接任房主时不把他加回来；他回来算已重新加入")]
    public void Dropped_member_is_not_revived_by_a_new_host()
    {
        var lobby = Four();
        lobby.Cut.Add("b");
        Pass(lobby, Silence);
        // a 走了，c 接任：服务那边 b 还挂着名、资料也还在
        lobby.NextOwner = "c";
        lobby.Remove("a", dropped: false);
        lobby.Run();
        var c = lobby.Links["c"];
        Assert.That(c.IsHost);
        Assert.That(c.Room!.Members.Select(m => m.Id), Is.EquivalentTo(new[] { "c", "d" }));
        lobby.ClearNotes();
        c.Message("b", "J|" + ProfileOf("B"));
        Assert.That(Notes(c, LinkNoteKind.Rejoined).Single().Name, Is.EqualTo("B"));
    }

    [Test(Description = "B10-42 不该报的时候不报：没进房、迁移中、本人是所有者但还没建好房都不发；迁移中房主也不判断线")]
    public void No_beats_outside_a_settled_room()
    {
        var z = Solo("z");
        z.Tick();
        Assert.That(z.Out, Is.Empty, "没进房");
        var lobby = Four();
        // 本人是所有者、房间数据里是别人留下的快照（还没接任）：没人可报
        var o = Solo("o");
        o.Entered("o", new[] { "o" }, Ver, lobby.Data["room"], NoProfiles, M1, null);
        o.Out.Clear();
        o.Tick();
        Assert.That(o.IsHost, Is.False);
        Assert.That(o.Out, Is.Empty, "本人是所有者");
        lobby.Cut.Add("d");
        lobby.Members.Remove("a");
        foreach (var id in new[] { "b", "c" }) lobby.Links[id].MemberLeft("a", true); // 所有者一直没换过来
        lobby.Sent.Clear();
        lobby.Now = RoomLink.MigrationTimeoutMs - 1;
        lobby.Tick();
        Assert.That(lobby.Sent, Is.Empty, "迁移中不报");
        Assert.That(lobby.Links["b"].Room!.Find("d"), Is.Not.Null, "迁移中不判断线");
        Assert.That(lobby.Links["b"].Room!.Migrating);
    }

    [Test(Description = "B10-43 还没进到房间里的人每 2 秒发一次我来了，发给房间所有者；所有者换了发给新的")]
    public void Newcomer_repeats_hello_to_the_owner()
    {
        long now = 0;
        var e = Solo("e", () => now);
        e.Entered("a", new[] { "a", "e" }, Ver, null, NoProfiles, M1, null);
        e.Out.Clear();
        var hello = "J|" + RoomWire.Profile(new MemberProfile { Name = "E" });
        e.Tick();
        Assert.That(e.Out.Select(o => (o.Op, o.Key, o.Text)), Is.EqualTo(new[] { (LinkOp.Send, "a", hello) }));
        now = Beat - 1;
        e.Tick();
        Assert.That(e.Out.Count, Is.EqualTo(1), "差 1 毫秒");
        e.OwnerChanged("b");
        now = Beat;
        e.Tick();
        Assert.That(e.Out.Select(o => o.Key), Is.EqualTo(new[] { "a", "b" }));
        Assert.That(e.Out[1].Text, Is.EqualTo(hello));
    }
}
