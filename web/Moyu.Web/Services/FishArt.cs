using System.Globalization;
using Moyu.Core.Scene;

namespace Moyu.Web.Services;

/// <summary>
/// 现行六鱼和三张场景图的素材地址与几何（B13，场景与鱼类美术 02 §2、§3）。素材和完整参数在 wwwroot/img/art/manifest.json；
/// 这里只抄页面排版要用的几项：默认表情图（proud，320×200 帧空间）里鱼身的范围和鱼嘴。
/// 游动、上钩的帧数、列数和逐帧鱼嘴由 js/art.js 读 manifest，不在这里重复。
/// </summary>
public static class FishArt
{
    public const double FrameWidth = 320;
    public const double FrameHeight = 200;

    /// <summary>鱼身在 320×200 帧里的范围（右、下不含，同 manifest 的 artBox）和鱼嘴（manifest 的 proud.mouthDerived）。</summary>
    public sealed record Box(double X0, double Y0, double X1, double Y1, double MouthX, double MouthY)
    {
        public double Width => X1 - X0;
        public double Cx => (X0 + X1) / 2;
        public double Cy => (Y0 + Y1) / 2;
    }

    private static readonly Dictionary<string, Box> Boxes = new()
    {
        ["TMP_F001"] = new(42, 57, 279, 144, 42, 106.5),
        ["TMP_F002"] = new(42, 64, 279, 137, 42, 110),
        ["TMP_F003"] = new(45, 33, 276, 168, 45, 100.5),
        ["TMP_F101"] = new(43, 33, 278, 168, 43, 104),
        ["TMP_F201"] = new(42, 62, 279, 139, 42, 99),
        ["TMP_F301"] = new(49, 33, 272, 168, 49, 111),
    };

    /// <summary>不认识的鱼种（不该出现，档案校验会拦）按第一种的框排版，图地址照样带它自己的编号。</summary>
    public static Box BoxOf(string species) => Boxes.TryGetValue(species, out var b) ? b : Boxes["TMP_F001"];

    /// <summary>静态展示（出鱼卡片、鱼篓、图鉴、鱼获提示、帧表没到时的鱼缸和上钩）用的默认表情图（Q38 建议 A）。</summary>
    public static string Still(string species) => $"img/art/fish/{species}/proud.webp";

    /// <summary>场景原画地址：地图一池塘、地图二湖泊、地图三近海（ART-002-01）。</summary>
    public static string SceneSrc(string mapId) => mapId switch
    {
        MapCatalog.Pond => "img/art/scene/pond.webp",
        MapCatalog.Stream => "img/art/scene/lake.webp",
        _ => "img/art/scene/sea.webp",
    };

    public static string F(double v) => v.ToString("0.##", CultureInfo.InvariantCulture);
    public static string Pt(ScenePoint p) => F(p.X) + "," + F(p.Y);
}
