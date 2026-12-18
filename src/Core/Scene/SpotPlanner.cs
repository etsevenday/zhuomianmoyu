using System;
using System.Collections.Generic;
using System.Linq;

namespace Moyu.Core.Scene
{
    public enum PlaceResult
    {
        /// <summary>放得下，落点就是点击处。</summary>
        Placed,
        /// <summary>脚点不在岸区多边形里（天空、水面、底栏、装饰、岸线外），不算一次选位。</summary>
        NotInArea,
        /// <summary>在岸区里但和别人的占地框重叠：保留原位并反馈（DEC-14）。</summary>
        NoRoom,
    }

    /// <summary>
    /// 选位与自动安排（09 §4、Q36 选 A）。落点是角色脚下的点：脚点在当前地图岸区多边形里才算在区域内，
    /// 不要求占地框整个在里面，也没有装饰禁入块；不同角色的占地框（宽 180、深 40）不能重叠，竿线、水花等表现可以交叠。
    /// 浅水 Q35 起不站人。放不下时不改投到别的空位。
    /// </summary>
    public sealed class SpotPlanner
    {
        /// <summary>角色占地框宽（画布单位）：只取身体宽度，允许并排紧挨（DEC-14）。</summary>
        public const double FootprintWidth = 180;
        /// <summary>角色占地框前后深度。</summary>
        public const double FootprintDepth = 40;
        /// <summary>自动安排时从锚点向两侧试探的横向步长。</summary>
        public const double ArrangeStep = 20;
        /// <summary>自动安排第二轮（同一竖线上前后错开）试探的纵向步长。</summary>
        public const double DepthStep = 10;
        /// <summary>落漂点在脚点右边多远（画布单位）：参考演出里浮漂都在脚位右边 0.08074 个图宽（约 129）。</summary>
        public const double CastOffsetX = 129;
        /// <summary>落漂点离浅水左右两端至少多远，免得落在尖角上。</summary>
        public const double FloatMargin = 20;

        public static SceneRect Footprint(ScenePoint feet) =>
            new SceneRect(feet.X - FootprintWidth / 2, feet.Y - FootprintDepth / 2,
                feet.X + FootprintWidth / 2, feet.Y + FootprintDepth / 2);

        /// <summary>点击某处换位。others 是房间里其他成员的已确认落点（单人时为空）。</summary>
        public PlaceResult TryPlace(MapDef map, FishingMode mode, ScenePoint target, IEnumerable<ScenePoint> others)
        {
            if (mode.Area() != AreaKind.Shore || !map.Shore.Contains(target)) return PlaceResult.NotInArea;
            return Fits(target, others) ? PlaceResult.Placed : PlaceResult.NoRoom;
        }

        /// <summary>
        /// 首次进入、切地图、旧落点失效时系统先安排一个放得下的位置（09 §4.2）。从地图锚点向两侧按 20 一步交替试探竖线：
        /// 第一轮只试每条竖线穿过岸区那一段的中点（大家并排站）；整排都放不下，第二轮再在每条竖线上从中点往前后按 10 一步错开试。
        /// 取第一个在岸区里、放得下的点；都放不下返回 null（安排失败）。浅水的模式不安排。
        /// </summary>
        public ScenePoint? Arrange(MapDef map, FishingMode mode, IEnumerable<ScenePoint> others)
        {
            if (mode.Area() != AreaKind.Shore) return null;
            var occupied = others.ToList();
            var shore = map.Shore;
            var bounds = shore.Bounds;
            double anchor = Math.Max(bounds.Left, Math.Min(bounds.Right, map.ShoreAnchorX));
            // 锚点夹在岸区左右之间，往两侧各走"岸区宽 / 步长"步就盖住了整个岸区；多走的竖线在岸区外，碰不到多边形，直接跳过
            // Stryker disable once Arithmetic : 步数多算不影响结果，见上
            int maxSteps = (int)Math.Ceiling((bounds.Right - bounds.Left) / ArrangeStep);
            foreach (bool staggered in new[] { false, true })
            {
                for (int i = 0; i <= maxSteps; i++)
                {
                    // i 为 0 时两点都是锚点本身，重复试一次无妨
                    foreach (double x in new[] { anchor + i * ArrangeStep, anchor - i * ArrangeStep })
                    {
                        var span = shore.VerticalSpan(x);
                        if (span == null) continue;
                        foreach (double y in Rows(span.Value.Top, span.Value.Bottom, staggered))
                        {
                            var p = new ScenePoint(x, y);
                            if (shore.Contains(p) && Fits(p, occupied)) return p;
                        }
                    }
                }
            }
            return null;
        }

        /// <summary>
        /// 落漂点（02 §2.3）：从脚点往右 CastOffsetX，夹在浅水左右两端以内，取那条竖线穿过浅水那一段的中点。
        /// 角色横向移动多少，落漂跟着移动多少（到浅水两端为止）；落漂点总在浅水多边形里。浅水宽度要大于 2 × FloatMargin。
        /// </summary>
        public static ScenePoint FloatPoint(MapDef map, ScenePoint feet)
        {
            var bounds = map.Shallow.Bounds;
            double x = Math.Max(bounds.Left + FloatMargin, Math.Min(bounds.Right - FloatMargin, feet.X + CastOffsetX));
            var span = map.Shallow.VerticalSpan(x)!.Value;
            return new ScenePoint(x, (span.Top + span.Bottom) / 2);
        }

        /// <summary>一条竖线上要试的 y：第一轮只有中点；第二轮从中点往下、往上交替错开（不含中点，第一轮试过了）。</summary>
        private static IEnumerable<double> Rows(double top, double bottom, bool staggered)
        {
            double mid = (top + bottom) / 2;
            if (!staggered)
            {
                yield return mid;
                yield break;
            }
            for (double d = DepthStep; mid - d > top; d += DepthStep)
            {
                yield return mid + d;
                yield return mid - d;
            }
        }

        private static bool Fits(ScenePoint feet, IEnumerable<ScenePoint> others)
        {
            var box = Footprint(feet);
            foreach (var other in others)
                if (Footprint(other).Intersects(box)) return false;
            return true;
        }
    }
}
