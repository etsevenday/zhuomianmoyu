using System.Text.Json;
using Microsoft.JSInterop;
using Moyu.Core.Play;

namespace Moyu.Web.Services;

/// <summary>结果页上的一抽：存进去的回执（B14-86）。Seq 每抽一次加一，页面按它重播揭晓动画。</summary>
public sealed record DrawShow(LedgerEntry Receipt, int Seq);

/// <summary>开发入口的"试穿"：场景里本人显示成这一身，不要求拥有、不存档（用例表"试穿入口"）。</summary>
public sealed record LookOverride(string Role, string Hat, string Cloth, string Rod);

/// <summary>
/// 角色与外观（B14，Q34、WE-07—09）：选角色、抽奖结果页、旧档清退提示、角色资源就绪；以及 B14 的开发入口。
/// 角色和装备都在档案副本上改、存成功才换上（和别的管理操作一样，WA-06）。
/// </summary>
public sealed partial class PetSession
{
    private const int RevealMs = 1400;

    /// <summary>角色清单已经读到（js/rig.js 回调）。没读到之前不抽（TXT-SKIN-018），以免抽到了却画不出来。</summary>
    public bool RigReady { get; private set; }

    public void OnRigReady(bool ready)
    {
        RigReady = ready;
        Notify();
    }

    // ---- 抽奖结果页（B14-86） ----

    /// <summary>正在提交一抽：按钮不可点，不会连点出两笔。</summary>
    public bool Drawing { get; private set; }
    /// <summary>结果页上的这一抽；关掉为 null。</summary>
    public DrawShow? DrawResult { get; private set; }
    /// <summary>揭晓动画放完（或被跳过）了。</summary>
    public bool DrawRevealed => DrawResult != null && _revealedSeq == DrawResult.Seq;
    private int _drawShowSeq;
    private int _revealedSeq;

    /// <summary>结果页出来时调：过一会儿自动揭晓；跳过就是马上揭晓。两者都只改显示，这一抽早已存好。</summary>
    public void StartReveal()
    {
        if (DrawResult is not { } d || _revealing == d.Seq) return;
        _revealing = d.Seq;
        _ = Later(RevealMs, CancellationToken.None, () =>
        {
            if (DrawResult?.Seq == d.Seq) _revealedSeq = d.Seq;
            Notify();
            return Task.CompletedTask;
        });
    }
    private int _revealing;

    public void SkipReveal()
    {
        if (DrawResult is { } d) _revealedSeq = d.Seq;
        Notify();
    }

    public void CloseDrawResult()
    {
        DrawResult = null;
        Notify();
    }

    /// <summary>结果页的"装备"：装上这一件再关掉结果页；存不进就留在结果页并提示。</summary>
    public async Task EquipDrawnAsync()
    {
        if (DrawResult is not { } d || d.Receipt.SkinId is not { } id) return;
        if (!CanPlay) return;
        var (r, saved) = await TransactAsync(e => e.Equip(id), r => r);
        if (r && !saved)
        {
            Say(Texts.SaveFailed, true);
            return;
        }
        if (DrawResult?.Seq == d.Seq) DrawResult = null;
        Notify();
    }

    // ---- 选角色（WE-07，TXT-ROLE-001—004） ----

    /// <summary>皮肤页里正在看的是选角色页。</summary>
    public bool RolePickerOpen { get; set; }
    /// <summary>选角色页上点中的那位（还没确认）。</summary>
    public string? RolePick { get; set; }
    private bool _roleOfferDismissed;

    /// <summary>第一次的选角色入口（B14-80）：档里还没选过角色（新档、旧档迁移后）就出现，选过就不再出现；本次关掉的这次不再出现。</summary>
    public bool RoleOffer => CanPlay && Play!.Profile.RoleChosen == false && !_roleOfferDismissed;

    public void DismissRoleOffer()
    {
        _roleOfferDismissed = true;
        Notify();
    }

    /// <summary>打开选角色页（皮肤页里的一页），先点中现在的角色。</summary>
    public void OpenRolePicker()
    {
        RolePickerOpen = true;
        RolePick = Play?.Role ?? SkinCatalog.DefaultRole;
        Pet.State.Panel = Moyu.Core.State.Panel.Skin;
        Notify();
    }

    /// <summary>"就选这位"：免费，存成功才算；选过以后第一次的入口不再出现。装备不变（B14-65）。</summary>
    public async Task SelectRoleAsync(string roleId)
    {
        if (!CanPlay) return;
        var (r, saved) = await TransactAsync(e => e.SelectRole(roleId), r => r);
        if (r && !saved)
        {
            Say(Texts.SaveFailed, true);
            return;
        }
        if (r) RolePickerOpen = false;
        Notify();
    }

    // ---- 旧档清退提示（WE-09，TXT-SKIN-022） ----

    /// <summary>旧档这次读进来时清退了旧外观、并且已经存进去：提示一次。新档不提示；存不进不提示（下次读档会再迁、再提示）。</summary>
    public bool LegacyNotice { get; private set; }

    public void DismissLegacyNotice()
    {
        LegacyNotice = false;
        Notify();
    }

    // ---- 角色动作 ----

    /// <summary>让场景里某个角色播一个动作（lift / catch / miss），角色没画出来就算了。</summary>
    private async Task PlayClipAsync(string actorId, string clip)
    {
        try
        {
            await _js.InvokeVoidAsync("moyuRig.play", actorId, clip);
        }
        catch (JSException) { }
        catch (InvalidOperationException) { }
    }

    // ---- 开发入口（?dev=1） ----

    public LookOverride? DevTryOnLook { get; private set; }

    /// <summary>试穿任意一身（不要求拥有、不存档）；全空就取消试穿。返回场景里本人现在显示的。</summary>
    public string DevTryOn(string? role, string? hat, string? cloth, string? rod)
    {
        if (role == null && hat == null && cloth == null && rod == null) DevTryOnLook = null;
        else DevTryOnLook = new LookOverride(
            SkinCatalog.RoleOrDefault(role ?? Play?.Role),
            Skins.OrBase(SkinCategory.Hat, hat ?? Equipped(SkinCategory.Hat)),
            Skins.OrBase(SkinCategory.Cloth, cloth ?? Equipped(SkinCategory.Cloth)),
            Skins.OrBase(SkinCategory.Rod, rod ?? Equipped(SkinCategory.Rod)));
        Notify();
        return $"{ShownRole} {Shown(SkinCategory.Hat)} {Shown(SkinCategory.Cloth)} {Shown(SkinCategory.Rod)}";
    }

    public sealed class DevWardrobeSpec
    {
        /// <summary>持有：物品 ID 列表；"all" 全部 90 件；"none" 清空；不给不动。</summary>
        public JsonElement? Own { get; set; }
        public string? Role { get; set; }
        public bool? RoleChosen { get; set; }
        public string? Hat { get; set; }
        public string? Cloth { get; set; }
        public string? Rod { get; set; }
        public int? Streak { get; set; }
        public int? Coins { get; set; }
    }

    /// <summary>
    /// 开发入口：直接造外观相关的档（持有、角色、三件装备、连续重复计数、金币），走一笔普通的保存。
    /// 装备不检查是否拥有（造夹具用），不认识的 ID 按部位回到基础件。返回保存成功没有。
    /// </summary>
    public async Task<bool> DevWardrobeAsync(string json)
    {
        if (!CanPlay) return false;
        var spec = JsonSerializer.Deserialize<DevWardrobeSpec>(json, new JsonSerializerOptions { PropertyNameCaseInsensitive = true }) ?? new();
        var (_, saved) = await TransactAsync(e =>
        {
            var p = e.Profile;
            if (spec.Own is { } own)
            {
                if (own.ValueKind == JsonValueKind.String && own.GetString() == "all") p.OwnedSkins = Skins.Pool.Select(s => s.Id).ToList();
                else if (own.ValueKind == JsonValueKind.String) p.OwnedSkins = new();
                else if (own.ValueKind == JsonValueKind.Array)
                    p.OwnedSkins = own.EnumerateArray().Select(x => x.GetString()).Where(id => Skins.Find(id) is { IsBase: false }).Distinct().ToList()!;
            }
            if (spec.Role != null) p.Role = SkinCatalog.RoleOrDefault(spec.Role);
            if (spec.RoleChosen is { } chosen) p.RoleChosen = chosen;
            if (spec.Hat != null) p.Equipped[nameof(SkinCategory.Hat)] = Skins.OrBase(SkinCategory.Hat, spec.Hat);
            if (spec.Cloth != null) p.Equipped[nameof(SkinCategory.Cloth)] = Skins.OrBase(SkinCategory.Cloth, spec.Cloth);
            if (spec.Rod != null) p.Equipped[nameof(SkinCategory.Rod)] = Skins.OrBase(SkinCategory.Rod, spec.Rod);
            if (spec.Streak is { } n) p.DuplicateStreak = Math.Max(0, n);
            if (spec.Coins is { } c) p.Coins = Math.Max(0, c);
            return true;
        }, r => r);
        return saved;
    }

    /// <summary>开发入口：给模拟成员换一身（角色、帽、衣、竿；不认识的按基础件），返回成员现在的样子；没有这个模拟成员返回空串。</summary>
    public string DevRoomLook(string memberId, string? role, string? hat, string? cloth, string? rod)
    {
        if (Room?.Find(memberId) is not { IsSimulated: true } m) return "";
        if (role != null) m.Role = SkinCatalog.RoleOrDefault(role);
        if (hat != null) m.Hat = Skins.OrBase(SkinCategory.Hat, hat);
        if (cloth != null) m.Cloth = Skins.OrBase(SkinCategory.Cloth, cloth);
        if (rod != null) m.Rod = Skins.OrBase(SkinCategory.Rod, rod);
        Notify();
        return $"{m.Role} {m.Hat} {m.Cloth} {m.Rod}";
    }
}
