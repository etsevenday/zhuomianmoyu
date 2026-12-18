using System;
using System.Collections.Generic;
using System.Linq;

namespace Moyu.Core.Scene
{
    /// <summary>
    /// 小窗内部画布坐标：1600×900（16:9），与效果图同向，左上为原点。
    /// 地图位置用这套坐标，和桌面窗口位置是两套数据（09 §3）。
    /// </summary>
    public static class SceneCanvas
    {
        public const double Width = 1600;
        public const double Height = 900;
        /// <summary>底栏上沿；场景只画在它上面。</summary>
        public const double BottomBarTop = 780;

        /// <summary>原画铺进画布的缩放：整张放得下、不裁（场景与鱼类美术 02 §2.2：s = min(W/Iw, H/Ih)）。</summary>
        public static double FitScale(double imageWidth, double imageHeight) => Math.Min(Width / imageWidth, Height / imageHeight);

        /// <summary>
        /// 原画归一化坐标 (u, v)（左上为 0，向右、向下到 1）换成画布坐标（02 §2.2）：
        /// x = (W − Iw·s)/2 + u·Iw·s，y = (H − Ih·s)/2 + v·Ih·s。画图、命中、脚位和水花共用这一个变换。
        /// </summary>
        public static ScenePoint FromImage(double imageWidth, double imageHeight, double u, double v)
        {
            double s = FitScale(imageWidth, imageHeight);
            return new ScenePoint((Width - imageWidth * s) / 2 + u * imageWidth * s, (Height - imageHeight * s) / 2 + v * imageHeight * s);
        }
    }

    public readonly struct ScenePoint : IEquatable<ScenePoint>
    {
        public double X { get; }
        public double Y { get; }

        public ScenePoint(double x, double y)
        {
            X = x;
            Y = y;
        }

        public bool Equals(ScenePoint other) => X.Equals(other.X) && Y.Equals(other.Y);
        public override bool Equals(object? obj) => obj is ScenePoint p && Equals(p);
        // Stryker disable once all : 只供字典与调试输出，不属于玩法规则
        public override int GetHashCode() => X.GetHashCode() * 397 ^ Y.GetHashCode();
        // Stryker disable once all : 同上
        public override string ToString() => $"({X:0.#}, {Y:0.#})";
    }

    public readonly struct SceneRect
    {
        public double Left { get; }
        public double Top { get; }
        public double Right { get; }
        public double Bottom { get; }

        public SceneRect(double left, double top, double right, double bottom)
        {
            Left = Math.Min(left, right);
            Right = Math.Max(left, right);
            Top = Math.Min(top, bottom);
            Bottom = Math.Max(top, bottom);
        }

        public bool Intersects(SceneRect r) => r.Left < Right && r.Right > Left && r.Top < Bottom && r.Bottom > Top;
    }

    /// <summary>
    /// 画布上的一个简单多边形（顶点按顺序首尾相连），地图的岸区、浅水都用它（Q36 选 A）。
    /// 点在不在里面按奇偶规则判；恰好压在边上的点归哪边不保证，规则只看边内外各差 1 的点（B13-06）。
    /// </summary>
    public sealed class ScenePolygon
    {
        private readonly ScenePoint[] _points;

        public IReadOnlyList<ScenePoint> Points => _points;
        /// <summary>外接矩形。</summary>
        public SceneRect Bounds { get; }

        public ScenePolygon(IEnumerable<ScenePoint> points)
        {
            _points = points.ToArray();
            // Stryker disable once String : 异常说明只给开发看，不影响任何规则
            if (_points.Length < 3) throw new ArgumentException("多边形至少要 3 个顶点", nameof(points));
            Bounds = new SceneRect(_points.Min(p => p.X), _points.Min(p => p.Y), _points.Max(p => p.X), _points.Max(p => p.Y));
        }

        /// <summary>点在多边形里（奇偶规则：从点往右的水平射线和边相交奇数次）。</summary>
        public bool Contains(ScenePoint p)
        {
            bool inside = false;
            for (int i = 0, j = _points.Length - 1; i < _points.Length; j = i++)
            {
                var a = _points[i];
                var b = _points[j];
                if ((a.Y > p.Y) != (b.Y > p.Y) && p.X < (b.X - a.X) * (p.Y - a.Y) / (b.Y - a.Y) + a.X)
                    inside = !inside;
            }
            return inside;
        }

        /// <summary>
        /// 竖线 x 穿过多边形的那几段里最长的一段（上沿、下沿的 y）；竖线碰不到多边形返回 null。
        /// 自动安排和落漂取这一段的中点，中点一定在多边形里。
        /// </summary>
        public (double Top, double Bottom)? VerticalSpan(double x)
        {
            var ys = new List<double>();
            for (int i = 0, j = _points.Length - 1; i < _points.Length; j = i++)
            {
                var a = _points[i];
                var b = _points[j];
                if ((a.X > x) != (b.X > x)) ys.Add(a.Y + (b.Y - a.Y) * (x - a.X) / (b.X - a.X));
            }
            ys.Sort();
            (double Top, double Bottom)? best = null;
            // 每条边是否跨过 x 只看两端在 x 哪一侧，绕一圈回到起点，跨过的次数一定是偶数，k + 1 不会越界
            for (int k = 0; k < ys.Count; k += 2)
                if (best == null || ys[k + 1] - ys[k] > best.Value.Bottom - best.Value.Top) best = (ys[k], ys[k + 1]);
            return best;
        }
    }
}
