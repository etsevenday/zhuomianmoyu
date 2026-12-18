using System.Collections.Generic;
using System.Linq;

namespace Moyu.Core.Scene
{
    /// <summary>
    /// 一张地图：场景原画的尺寸和两块区域（场景与鱼类美术 02 §2、Q36 选 A）。
    /// 岸区（shore）是路亚、手竿的站位范围，只看脚点在不在里面，不另设装饰禁入块；
    /// 浅水（shallow）Q35 起不再站人，只当水面范围，浮漂和波纹落在里面。
    /// 区域顶点按交付的归一化坐标保存，换成 1600×900 画布坐标后用。
    /// </summary>
    public sealed class MapDef
    {
        public string Id { get; }
        /// <summary>显示名，按文案定稿 TXT-B0-016（地图一/二/三）。</summary>
        public string PlaceholderName { get; }
        /// <summary>场景原画的像素尺寸（map-layouts.json 的 imageSize）。</summary>
        public double ImageWidth { get; }
        public double ImageHeight { get; }
        /// <summary>岸区、浅水的归一化顶点（u, v 放在 X, Y 里），和交付的索引逐点相同。</summary>
        public IReadOnlyList<ScenePoint> ShoreUv { get; }
        public IReadOnlyList<ScenePoint> ShallowUv { get; }
        /// <summary>画布坐标的岸区多边形。</summary>
        public ScenePolygon Shore { get; }
        /// <summary>画布坐标的浅水多边形（水面范围）。</summary>
        public ScenePolygon Shallow { get; }
        /// <summary>自动安排时优先靠近的横坐标（画布单位）。</summary>
        public double ShoreAnchorX { get; }

        private MapDef(string id, string placeholderName, double imageWidth, double imageHeight,
            IReadOnlyList<ScenePoint> shoreUv, IReadOnlyList<ScenePoint> shallowUv, ScenePolygon shore, ScenePolygon shallow, double shoreAnchorX)
        {
            Id = id;
            PlaceholderName = placeholderName;
            ImageWidth = imageWidth;
            ImageHeight = imageHeight;
            ShoreUv = shoreUv;
            ShallowUv = shallowUv;
            Shore = shore;
            Shallow = shallow;
            ShoreAnchorX = shoreAnchorX;
        }

        /// <summary>按原画尺寸和归一化顶点建图，顶点按 02 §2.2 换成画布坐标。</summary>
        public MapDef(string id, string placeholderName, double imageWidth, double imageHeight,
            IEnumerable<(double U, double V)> shore, IEnumerable<(double U, double V)> shallow, double shoreAnchorX)
            : this(id, placeholderName, imageWidth, imageHeight, Uv(shore), Uv(shallow),
                  ToCanvas(imageWidth, imageHeight, shore), ToCanvas(imageWidth, imageHeight, shallow), shoreAnchorX)
        {
        }

        /// <summary>直接用画布坐标建图（原画就是 1600×900，不缩放、不留边）。测试造特殊形状的区域用。</summary>
        public static MapDef InCanvas(string id, string placeholderName, IEnumerable<ScenePoint> shore, IEnumerable<ScenePoint> shallow, double shoreAnchorX)
        {
            var s = shore.ToList();
            var w = shallow.ToList();
            ScenePoint Norm(ScenePoint p) => new ScenePoint(p.X / SceneCanvas.Width, p.Y / SceneCanvas.Height);
            return new MapDef(id, placeholderName, SceneCanvas.Width, SceneCanvas.Height, s.Select(Norm).ToList(), w.Select(Norm).ToList(),
                new ScenePolygon(s), new ScenePolygon(w), shoreAnchorX);
        }

        /// <summary>原画上的归一化坐标换成画布坐标。</summary>
        public ScenePoint ToCanvas(double u, double v) => SceneCanvas.FromImage(ImageWidth, ImageHeight, u, v);

        /// <summary>原画在画布上占的矩形（左右或上下留边居中）。</summary>
        public SceneRect ImageRect
        {
            get
            {
                var a = ToCanvas(0, 0);
                var b = ToCanvas(1, 1);
                return new SceneRect(a.X, a.Y, b.X, b.Y);
            }
        }

        private static IReadOnlyList<ScenePoint> Uv(IEnumerable<(double U, double V)> points) =>
            points.Select(p => new ScenePoint(p.U, p.V)).ToList();

        private static ScenePolygon ToCanvas(double w, double h, IEnumerable<(double U, double V)> points) =>
            new ScenePolygon(points.Select(p => SceneCanvas.FromImage(w, h, p.U, p.V)));
    }

    /// <summary>
    /// 首发三张地图（用户基线）：池塘、湖泊、近海。原画尺寸和区域顶点照 `场景与鱼类美术接入 v0.1/assets/map-layouts.json`
    /// （2026-12-11 版）抄成内核数据，内核不读文件；测试读那份 JSON 逐点比对（B13-02）。
    /// </summary>
    public sealed class MapCatalog
    {
        public const string Pond = "map1";
        public const string Stream = "map2";
        public const string Bay = "map3";

        /// <summary>
        /// 一个人时自动安排先找的横坐标：五人岸钓样例（Q36）最左一个脚位的 x。三张图都从左边排起，
        /// 和以前占位图从左侧锚点排起一样。
        /// </summary>
        public const double DefaultShoreAnchorX = 350;

        private readonly List<MapDef> _maps;

        public MapCatalog(IEnumerable<MapDef> maps)
        {
            _maps = maps.ToList();
        }

        public IReadOnlyList<MapDef> All => _maps;
        public MapDef Default => _maps[0];

        public MapDef? Find(string? id) => _maps.FirstOrDefault(m => m.Id == id);

        public static MapCatalog Create()
        {
            var pond = new MapDef(Pond, "地图一", 1671, 941,
                new[]
                {
                    (0.16328, 0.51222), (0.24821, 0.46652), (0.3756, 0.45377), (0.57057, 0.45058), (0.71531, 0.48353), (0.79665, 0.51966),
                    (0.78648, 0.58023), (0.68541, 0.55898), (0.5951, 0.51116), (0.45813, 0.50797), (0.3134, 0.55579), (0.18361, 0.58874),
                },
                new[]
                {
                    (0.1878, 0.63018), (0.30203, 0.58767), (0.41029, 0.56642), (0.49641, 0.56217), (0.6244, 0.5898), (0.74581, 0.63868),
                    (0.85885, 0.65462), (0.8439, 0.72795), (0.75, 0.7237), (0.62201, 0.69075), (0.48026, 0.65994), (0.37201, 0.68119),
                    (0.24761, 0.72476),
                },
                DefaultShoreAnchorX);
            var lake = new MapDef(Stream, "地图二", 1672, 941,
                new[]
                {
                    (0.15849, 0.50053), (0.35407, 0.45165), (0.56998, 0.41339), (0.79007, 0.41233), (0.82177, 0.46546), (0.73565, 0.48778),
                    (0.60407, 0.50691), (0.48565, 0.54623), (0.3451, 0.56961), (0.23744, 0.60149), (0.1573, 0.60574),
                },
                new[]
                {
                    (0.15191, 0.65569), (0.25658, 0.63656), (0.39773, 0.60361), (0.51256, 0.58023), (0.64354, 0.55154), (0.8128, 0.53666),
                    (0.85347, 0.59936), (0.73804, 0.64931), (0.61603, 0.6695), (0.49761, 0.70351), (0.36902, 0.73007), (0.19199, 0.76514),
                },
                DefaultShoreAnchorX);
            var sea = new MapDef(Bay, "地图三", 1672, 941,
                new[]
                {
                    (0.1549, 0.42614), (0.3762, 0.45909), (0.54246, 0.48778), (0.69498, 0.45058), (0.81938, 0.42295), (0.79844, 0.49841),
                    (0.72548, 0.55579), (0.61483, 0.60786), (0.48146, 0.60361), (0.33792, 0.55685), (0.24402, 0.51116), (0.14952, 0.50372),
                },
                new[]
                {
                    (0.14294, 0.56854), (0.27273, 0.58555), (0.38756, 0.63443), (0.5299, 0.68225), (0.63995, 0.69607), (0.74163, 0.64293),
                    (0.84928, 0.57386), (0.86244, 0.66312), (0.75957, 0.72157), (0.64952, 0.78215), (0.49821, 0.76621), (0.37141, 0.71945),
                    (0.23026, 0.66419),
                },
                DefaultShoreAnchorX);
            return new MapCatalog(new[] { pond, lake, sea });
        }
    }
}
