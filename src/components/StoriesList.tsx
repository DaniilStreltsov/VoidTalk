import React, { useState, useEffect, useCallback } from "react";
import { collection, query, where, onSnapshot, doc, updateDoc, increment } from "firebase/firestore";
import { db } from "../firebase";
import { cn } from "../lib/utils";
import { Sparkles, Zap, Gift, Megaphone, Play, X, ChevronLeft, ChevronRight } from "lucide-react";

// Story image / video, or a gradient when the story has no media.
// (No third-party placeholder images: those leak every viewer's IP address.)
function StoryMedia({ story, gradient, className, thumbnail = false }) {
  const url = story.image || story.mediaUrl;
  if (!url) {
    return <div className={cn(className, "bg-gradient-to-br", gradient)} />;
  }
  if (story.mediaType === "video") {
    return thumbnail ? (
      <video src={url} className={className} muted playsInline preload="metadata" />
    ) : (
      <video src={url} className={className} muted playsInline autoPlay loop />
    );
  }
  return <img src={url} alt={story.title || ""} className={className} />;
}

export function StoriesList({ isPC }) {
  const [serverStories, setServerStories] = useState([]);
  const [activeStory, setActiveStory] = useState(null);
  const [now, setNow] = useState(Date.now());
  
  // Initialize viewedStories from localStorage
  const [viewedStories, setViewedStories] = useState(() => {
    try {
      const stored = localStorage.getItem("viewedStories");
      return stored ? new Set(JSON.parse(stored)) : new Set();
    } catch {
      return new Set();
    }
  });

  // Save viewedStories to localStorage whenever it changes
  useEffect(() => {
    try {
      localStorage.setItem("viewedStories", JSON.stringify(Array.from(viewedStories)));
    } catch {}
  }, [viewedStories]);

  useEffect(() => {
    // Only published stories are readable (drafts are admin-only, see
    // firestore.rules). Scheduled / expired ones are hidden by time here.
    const q = query(collection(db, "stories"), where("status", "==", "published"));
    const unsub = onSnapshot(q, (snap) => {
      const docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      setServerStories(docs);
      setNow(Date.now());
    }, (err) => console.warn("Stories listener error:", err));
    // Re-check scheduled / expiring stories every minute
    const tick = setInterval(() => setNow(Date.now()), 60000);
    return () => { unsub(); clearInterval(tick); };
  }, []);

  const liveStories = React.useMemo(() => {
    const toMs = (v) => (v?.toMillis ? v.toMillis() : v ? new Date(v).getTime() : null);
    return serverStories
      .filter((s) => {
        const start = toMs(s.publishAt);
        const end = toMs(s.expiresAt);
        return (!start || start <= now) && (!end || end > now);
      })
      .sort((a, b) => (toMs(b.publishAt || b.createdAt) || 0) - (toMs(a.publishAt || a.createdAt) || 0));
  }, [serverStories, now]);

  // Count a view the first time this device opens a story. Only an anonymous
  // +1 is stored (the rules allow nothing else) — not who viewed it.
  const countView = useCallback((story) => {
    if (viewedStories.has(story.id)) return;
    updateDoc(doc(db, "stories", story.id), { views: increment(1) }).catch(() => { });
  }, [viewedStories]);

  const handleOpenStory = useCallback((story) => {
    countView(story);
    setActiveStory(story);
    setViewedStories(prev => new Set([...prev, story.id]));
  }, [countView]);

  const handleCloseStory = useCallback(() => {
    setActiveStory(null);
  }, []);

  const handleNextStory = useCallback(() => {
    if (!activeStory) return;
    const currentIndex = liveStories.findIndex(s => s.id === activeStory.id);
    if (currentIndex < liveStories.length - 1) {
      const nextStory = liveStories[currentIndex + 1];
      countView(nextStory);
      setActiveStory(nextStory);
      setViewedStories(prev => new Set([...prev, nextStory.id]));
    } else {
      setActiveStory(null);
    }
  }, [activeStory, liveStories, countView]);

  const handlePrevStory = useCallback(() => {
    if (!activeStory) return;
    const currentIndex = liveStories.findIndex(s => s.id === activeStory.id);
    if (currentIndex > 0) {
      countView(liveStories[currentIndex - 1]);
      setActiveStory(liveStories[currentIndex - 1]);
      setViewedStories(prev => new Set([...prev, liveStories[currentIndex - 1].id]));
    }
  }, [activeStory, liveStories, countView]);

  // Keyboard: Esc closes, arrow keys move between stories
  useEffect(() => {
    if (!activeStory) return;
    const onKey = (e) => {
      if (e.key === "Escape") handleCloseStory();
      else if (e.key === "ArrowRight") handleNextStory();
      else if (e.key === "ArrowLeft") handlePrevStory();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeStory, handleCloseStory, handleNextStory, handlePrevStory]);

  const getStoryIcon = (type) => {
    switch (type) {
      case "update": return <Sparkles className="h-4 w-4" />;
      case "feature": return <Zap className="h-4 w-4" />;
      case "promo": return <Gift className="h-4 w-4" />;
      case "tip": return <Megaphone className="h-4 w-4" />;
      case "event": return <Play className="h-4 w-4" />;
      default: return <Sparkles className="h-4 w-4" />;
    }
  };

  const getStoryGradient = (type) => {
    switch (type) {
      case "update": return "from-blue-500 via-cyan-500 to-teal-500";
      case "feature": return "from-purple-500 via-pink-500 to-rose-500";
      case "promo": return "from-amber-500 via-orange-500 to-red-500";
      case "tip": return "from-green-500 via-emerald-500 to-teal-500";
      case "event": return "from-indigo-500 via-purple-500 to-pink-500";
      default: return "from-blue-500 via-purple-500 to-pink-500";
    }
  };

  if (liveStories.length === 0) return null;

  return (
    <>
      <div className="px-2 py-3">
        <div className="flex gap-3 overflow-x-auto pb-2 scrollbar-hide">
          {liveStories.map((story) => {
            const isViewed = viewedStories.has(story.id);
            return (
              <button
                key={story.id}
                onClick={() => handleOpenStory(story)}
                className="flex flex-col items-center gap-1.5 flex-shrink-0"
              >
                {/* Story Ring */}
                <div
                  className={cn(
                    "relative p-0.5 rounded-full",
                    isViewed
                      ? "bg-muted-foreground/30"
                      : "bg-gradient-to-tr " + getStoryGradient(story.type)
                  )}
                >
                  <div className="p-0.5 bg-background rounded-full">
                    <div className="relative h-16 w-16 rounded-full overflow-hidden bg-secondary">
                      <StoryMedia story={story} gradient={getStoryGradient(story.type)} className="h-full w-full object-cover" thumbnail />
                      {/* Type Icon Badge */}
                      <div className={cn(
                        "absolute bottom-0 right-0 h-6 w-6 rounded-full flex items-center justify-center text-white",
                        "bg-gradient-to-tr " + getStoryGradient(story.type)
                      )}>
                        {getStoryIcon(story.type)}
                      </div>
                    </div>
                  </div>
                  {/* New indicator dot */}
                  {story.isNew && !isViewed && (
                    <div className="absolute top-0 right-0 h-3 w-3 rounded-full bg-primary border-2 border-background" />
                  )}
                </div>
                {/* Story Label */}
                <div className="text-center max-w-16">
                  <p className={cn(
                    "text-xs font-medium truncate",
                    isViewed ? "text-muted-foreground" : "text-foreground"
                  )}>
                    {story.title}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Story Viewer Overlay: full screen on phones; a centred 9:16 card on
          wider screens, so images are never stretched or cropped. */}
      {activeStory && (() => {
        const activeIndex = liveStories.findIndex(s => s.id === activeStory.id);
        const url = activeStory.image || activeStory.mediaUrl;
        return (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black sm:bg-black/90 sm:backdrop-blur-sm"
          onClick={handleCloseStory}
          role="dialog"
          aria-modal="true"
          aria-label={activeStory.title || "Story"}
        >
          {/* Desktop previous / next arrows, outside the card */}
          <button
            onClick={(e) => { e.stopPropagation(); handlePrevStory(); }}
            disabled={activeIndex <= 0}
            className="absolute left-[calc(50%-min(45vh,240px)-64px)] hidden h-11 w-11 items-center justify-center rounded-full bg-white/10 text-white transition hover:bg-white/20 disabled:invisible sm:flex"
            aria-label="Previous story"
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); handleNextStory(); }}
            className="absolute right-[calc(50%-min(45vh,240px)-64px)] hidden h-11 w-11 items-center justify-center rounded-full bg-white/10 text-white transition hover:bg-white/20 sm:flex"
            aria-label="Next story"
          >
            <ChevronRight className="h-6 w-6" />
          </button>

          {/* The card */}
          <div
            className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-black sm:aspect-[9/16] sm:h-[min(90vh,853px)] sm:w-auto sm:rounded-2xl sm:shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Blurred fill behind media of any aspect ratio */}
            {url && activeStory.mediaType !== "video" && (
              <img src={url} alt="" aria-hidden className="absolute inset-0 h-full w-full scale-110 object-cover opacity-60 blur-2xl" />
            )}
            <StoryMedia
              story={activeStory}
              gradient={getStoryGradient(activeStory.type)}
              className={cn("absolute inset-0 h-full w-full", url ? "object-contain" : "")}
            />
            {/* Shade top and bottom so the text stays readable */}
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/60 via-transparent to-black/70" />

            {/* Progress bars */}
            <div className="absolute left-0 right-0 top-0 z-30 flex gap-1 p-2 pt-3">
              {liveStories.map((story, index) => (
                <div key={story.id} className="h-0.5 flex-1 overflow-hidden rounded-full bg-white/30">
                  <div className={cn("h-full bg-white transition-all duration-300", index <= activeIndex ? "w-full" : "w-0")} />
                </div>
              ))}
            </div>

            {/* Header */}
            <div className="absolute left-0 right-0 top-5 z-30 flex items-center justify-between gap-3 p-3">
              <div className="flex min-w-0 items-center gap-3">
                <div className={cn(
                  "flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white",
                  "bg-gradient-to-tr " + getStoryGradient(activeStory.type)
                )}>
                  {getStoryIcon(activeStory.type)}
                </div>
                <div className="min-w-0">
                  <p className="line-clamp-2 text-sm font-semibold leading-tight text-white">{activeStory.title}</p>
                  <p className="text-xs text-white/70">{activeStory.time || "Recently"}</p>
                </div>
              </div>
              <button
                onClick={handleCloseStory}
                className="shrink-0 rounded-full bg-white/10 p-2 transition-colors hover:bg-white/20"
                aria-label="Close"
              >
                <X className="h-5 w-5 text-white" />
              </button>
            </div>

            {/* Tap areas: left third = back, right two thirds = next */}
            <button onClick={handlePrevStory} className="absolute bottom-0 left-0 top-0 z-20 w-1/3" aria-label="Previous story" />
            <button onClick={handleNextStory} className="absolute bottom-0 right-0 top-0 z-20 w-2/3" aria-label="Next story" />

            {/* Bottom content */}
            {(activeStory.content || activeStory.link) && (
              <div className="absolute bottom-0 left-0 right-0 z-30 p-4">
                {activeStory.content && (
                  <div className="max-h-[40vh] overflow-y-auto rounded-2xl border border-white/20 bg-black/40 p-4 backdrop-blur-xl">
                    <h3 className="mb-1.5 font-semibold text-white">{activeStory.title}</h3>
                    <p className="text-sm leading-relaxed text-white/85">{activeStory.content}</p>
                  </div>
                )}
                {activeStory.link && (
                  <a href={activeStory.link} target="_blank" rel="noopener noreferrer" className="mt-3 block w-full rounded-lg bg-white py-2 text-center font-semibold text-black transition hover:bg-neutral-200">
                    Open Link
                  </a>
                )}
              </div>
            )}
          </div>
        </div>
        );
      })()}
    </>
  );
}
