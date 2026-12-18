using System.Collections.Generic;

namespace Moyu.Core.Scene
{
    /// <summary>三种玩法，同一时刻每位玩家只有一种是当前模式（DEC-06）。</summary>
    public enum FishingMode
    {
        /// <summary>路亚：岸边拉竿。</summary>
        Lure,
        /// <summary>摸鱼：下浅水探水。Q35 起暂停：选不到、进不去，枚举和旧进度留着。</summary>
        Wade,
        /// <summary>手竿：岸边竿架等待。</summary>
        Pole,
    }

    /// <summary>地图活动区域的种类（09 §3）。</summary>
    public enum AreaKind
    {
        Shore,
        Shallow,
    }

    public static class FishingModeExtensions
    {
        /// <summary>玩家现在能选的模式（Q35 暂停摸鱼，只开放路亚和手竿），按模式菜单的顺序。</summary>
        public static readonly IReadOnlyList<FishingMode> Selectable = new[] { FishingMode.Lure, FishingMode.Pole };

        /// <summary>路亚和手竿在岸边，摸鱼在浅水（09 §2）。</summary>
        public static AreaKind Area(this FishingMode mode) => mode == FishingMode.Wade ? AreaKind.Shallow : AreaKind.Shore;

        /// <summary>这个模式现在能不能选、能不能当当前模式（Q35）。不认识的值也不能。</summary>
        public static bool IsSelectable(this FishingMode mode) => mode == FishingMode.Lure || mode == FishingMode.Pole;
    }
}
