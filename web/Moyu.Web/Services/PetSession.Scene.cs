using Microsoft.JSInterop;
using Moyu.Core.Play;
using Moyu.Core.Rooms;
using Moyu.Core.Scene;

namespace Moyu.Web.Services;

/// <summary>场景里的一个角色（本人或房间成员），按这一帧画出来的样子。</summary>
public sealed record SceneActor(string Id, bool IsSelf, bool IsHost, string Name, int JoinOrder, FishingMode Mode, ScenePoint Spot,
    string Role, string Hat, string Cloth, string Rod);

/// <summary>
/// 这一帧场景画什么：哪张图（和它的命中区域是同一个版本）、谁站在哪。
/// Map 为 null：首屏的图还没解码好，场景只是透明的（没有图、没有命中区）。
/// </summary>
public sealed record SceneFrame(MapDef? Map, string? Src, string? Mask, bool InSync, IReadOnlyList<SceneActor> Actors);

/// <summary>一次上钩表现（场景与鱼类美术 02 §3.2、§3.3）：鱼挂在这个角色的线头上，播一次上钩帧，展示 CardMs 后收起。只作展示，不碰资产。</summary>
public sealed record HookShow(string Species, long T0, int Seq);

/// <summary>
/// 场景图与区域（B13，ART-002-01、06）。图和区域是同一个版本：一张图解码好、算好它的透明处之前，画面和命中都还是上一张图。
/// - 单机自己切图：先在后台把新图解码好，成功了才真的切（地图状态、落点、画面、区域在同一次渲染里一起换）；
///   新图加载失败就不切，地图、落点、画面都不变（现有代码没有切图失败的语义，取最保守的：不切过去）。
/// - 房间里房主切图：本人是房主时同上，图好了才发切图；别人切的图到了以后才换画面，没到之前画面和角色停在上一张图
///   的最后一帧，场景单击不判选位；加载失败每 3 秒重试，一直保持旧图。
/// 透明处（alpha 为 0）算留白：js/art.js 按整张图的 alpha 算出不透明处的轮廓，画成水面的命中区，岸区多边形也裁在里面，
/// 所以网页的单击、拖窗和 PC 的分区穿透（都按指针下面是不是实体判断）走的是同一个判断。
/// </summary>
public sealed partial class PetSession
{
    private const int SceneRetryMs = 3000;

    /// <summary>画面上正在显示的地图（图和区域）；首屏图还没好时为 null。</summary>
    public string? ShownMapId { get; private set; }

    /// <summary>画面和地图状态一致：可以按这张图判选位。</summary>
    public bool SceneInSync => ShownMapId != null && ShownMapId == Pet.State.MapId;

    /// <summary>各地图已经解码好的不透明处轮廓（场景坐标的路径），有了才算这张图能上屏。</summary>
    private readonly Dictionary<string, string> _masks = new();
    private string? _sceneLoading;
    private int _selectSeq;
    private SceneFrame? _lastFrame;

    private readonly Dictionary<string, HookShow> _hooks = new();
    private int _hookSeq;
    public IReadOnlyDictionary<string, HookShow> Hooks => _hooks;

    /// <summary>这一帧场景画什么；图对上了就按现在的状态画，没对上就停在上一张图的最后一帧。</summary>
    public SceneFrame Frame()
    {
        // 新地图的图已经解码好（自己切过、或房间换图前预载过）：当场换上，不留"新状态配旧图"的一帧
        if (ShownMapId != Pet.State.MapId && _masks.ContainsKey(Pet.State.MapId)) ShowMap(Pet.State.MapId);
        if (ShownMapId == null) return new SceneFrame(null, null, null, false, Array.Empty<SceneActor>());
        var map = Pet.Maps.Find(ShownMapId)!;
        if (ShownMapId == Pet.State.MapId)
        {
            _lastFrame = new SceneFrame(map, FishArt.SceneSrc(map.Id), _masks[map.Id], true, Actors());
            return _lastFrame;
        }
        return _lastFrame is { } last && last.Map?.Id == ShownMapId
            ? last with { InSync = false }
            : new SceneFrame(map, FishArt.SceneSrc(map.Id), _masks[map.Id], false, Array.Empty<SceneActor>());
    }

    private List<SceneActor> Actors()
    {
        // 好友按房间确认的落点画（好友也是各穿各的，Q20）；本人按自己窗口控制器里的落点画（房间确认后抄回来的）
        var list = new List<SceneActor>();
        if (Room is { } room)
            list.AddRange(room.Members.Where(m => !m.IsSelf && m.Spot.HasValue).Select(m =>
                new SceneActor(m.Id, false, m.Id == room.HostId, m.Name, m.JoinOrder, m.Mode, m.Spot!.Value, m.Role, m.Hat, m.Cloth, m.Rod)));
        if (Pet.State.Spot is { } spot) list.Add(SelfActor(spot));
        return list;
    }

    private SceneActor SelfActor(ScenePoint spot) => new(SelfId, true, Room != null && IsHost, SelfMember?.Name ?? "我",
        SelfMember?.JoinOrder ?? 0, Pet.State.Mode, spot, ShownRole, Shown(SkinCategory.Hat), Shown(SkinCategory.Cloth), Shown(SkinCategory.Rod));

    /// <summary>本人现在装着的（存档里的）。</summary>
    public string Equipped(SkinCategory c) => Play?.EquippedId(c) ?? Skins.BaseOf(c).Id;

    /// <summary>场景里本人显示的角色：开发入口"试穿"时是试穿的，否则是存档里的。</summary>
    public string ShownRole => DevTryOnLook?.Role ?? Play?.Role ?? SkinCatalog.DefaultRole;

    /// <summary>场景里本人显示的装备：开发入口"试穿"时是试穿的（不要求拥有、不存档），否则是存档里装着的。</summary>
    public string Shown(SkinCategory c) => DevTryOnLook is { } t ? c switch
    {
        SkinCategory.Hat => t.Hat,
        SkinCategory.Cloth => t.Cloth,
        _ => t.Rod,
    } : Equipped(c);

    private void ShowMap(string mapId)
    {
        if (ShownMapId == mapId) return;
        ShownMapId = mapId;
        _lastFrame = null;
        // 换了图，挂在旧位置上的鱼收起（鱼获本身早已按原结算路径记好，这里只是画面）
        _hooks.Clear();
    }

    /// <summary>解码这张地图的图、算好它的透明处；已经好了直接返回。失败返回 false（404、解码失败）。</summary>
    private async Task<bool> PrepareSceneAsync(string mapId)
    {
        if (_masks.ContainsKey(mapId)) return true;
        var map = Pet.Maps.Find(mapId);
        if (map == null) return false;
        var r = map.ImageRect;
        try
        {
            var mask = await _js.InvokeAsync<string?>("moyuArt.loadScene", FishArt.SceneSrc(mapId), r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top);
            if (string.IsNullOrEmpty(mask)) return false;
            _masks[mapId] = mask;
            return true;
        }
        catch (JSException)
        {
            return false;
        }
    }

    /// <summary>
    /// 每次渲染完调一次：地图状态和画面不一致（首屏、房间里跟着房主换了图）就去解码新图，好了再换画面；
    /// 失败的过 3 秒再试，期间一直显示旧图。
    /// </summary>
    public async Task EnsureSceneAsync()
    {
        var want = Pet.State.MapId;
        if (ShownMapId == want || _sceneLoading != null) return;
        _sceneLoading = want;
        bool ok;
        try
        {
            ok = await PrepareSceneAsync(want);
        }
        finally
        {
            _sceneLoading = null;
        }
        if (ok)
        {
            if (Pet.State.MapId == want) ShowMap(want);
            Notify();
            return;
        }
        _ = Later(SceneRetryMs, CancellationToken.None, () =>
        {
            Notify(); // 重新渲染，渲染完会再试
            return Task.CompletedTask;
        });
    }

    /// <summary>
    /// 地图面板里选图。单机：新图解码好才切，失败什么都不改；房间里本人是房主：图好了才发切图，其余照房间规则（Q17）。
    /// </summary>
    public async Task SelectMapAsync(string mapId)
    {
        var map = Pet.Maps.Find(mapId);
        bool switching = map != null && mapId != Pet.State.MapId;
        bool mayPreload = Room == null || (IsHost && !Room.Migrating);
        if (switching && mayPreload)
        {
            var seq = ++_selectSeq;
            if (!await PrepareSceneAsync(mapId)) return; // 加载失败：留在原图，地图、落点都不变
            if (seq != _selectSeq) return; // 等图的时候又选了别的图：以后选的为准
        }
        if (Room == null)
        {
            Pet.SelectMap(mapId);
            if (switching && Pet.State.MapId == mapId) ShowMap(mapId);
            Notify();
            return;
        }
        var r = Link?.SwitchMap(mapId) ?? Room.SwitchMap(SelfId, mapId);
        if (r == RoomResult.Migrating) Say(Texts.RoomMigratingLocked);
        else if (r == RoomResult.NotHost) Say(Texts.RoomHostOnlyMap);
        if (Link != null) _ = NetProcessAsync();
        else SyncSelf();
    }

    // ---- 上钩表现 ----

    /// <summary>某个角色钓中一条：鱼挂到他的线头上播一次上钩帧（本人是"已存进去的新鱼"，好友是房间认了的收获消息）。</summary>
    private void ShowHook(string ownerId, string species)
    {
        var show = new HookShow(species, Now, ++_hookSeq);
        _hooks[ownerId] = show;
        // 角色播一次"钓中"（role-rig.js catch，1540 毫秒）：线头留在落漂点，鱼挂在那里
        _ = PlayClipAsync(ownerId, "catch");
        _ = Later(CardMs, CancellationToken.None, () =>
        {
            if (_hooks.TryGetValue(ownerId, out var cur) && cur == show) _hooks.Remove(ownerId);
            Notify();
            return Task.CompletedTask;
        });
    }

    // ---- 开发入口（?dev=1） ----

    /// <summary>模拟房间加到 n 人（含本人）：没有房间先建一间；满了就停。返回现在的人数。</summary>
    public int DevRoomFill(int n)
    {
        if (Room == null) CreateRoom();
        if (Room == null) return 0;
        while (Room.Members.Count < n && Room.Members.Count < Room.Capacity && Link == null) AddFriend();
        Notify();
        return Room.Members.Count;
    }

    /// <summary>让某位模拟成员换模式（和房间规则走同一个 SetMode），返回房间的结果（Ok / Unchanged / Migrating / NotFound）。</summary>
    public string DevRoomMode(string memberId, string mode)
    {
        if (Room == null || Link != null) return "NotFound";
        if (!Enum.TryParse<FishingMode>(mode, out var m)) return "Unchanged";
        var r = Room.SetMode(memberId, m);
        SyncSelf();
        return r.ToString();
    }
}
