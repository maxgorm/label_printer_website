/**
 * Sentimo Website â€“ Main JavaScript
 * Handles: mobile menu, scroll animations, counter, video modal, nav highlighting, FAQ accordion
 */

(function () {
    "use strict";

    // ===================== DOM REFERENCES =====================
    const mobileMenuBtn = document.getElementById("mobile-menu-btn");
    const mobileMenu = document.getElementById("mobile-menu");
    const navbar = document.getElementById("navbar");
    const videoBtn = document.getElementById("watch-video-btn");
    const videoModal = document.getElementById("video-modal");
    const closeModal = document.getElementById("close-modal");
    const navLinks = document.querySelectorAll(".nav-link");

    // ===================== MOBILE MENU =====================
    function initMobileMenu() {
        if (!mobileMenuBtn || !mobileMenu) return;

        // Tell screen readers which element the button controls and whether it is open.
        function setMenuOpen(open) {
            mobileMenu.classList.toggle("hidden", !open);
            mobileMenuBtn.setAttribute("aria-expanded", String(open));
            mobileMenuBtn.setAttribute("aria-label", open ? "Close menu" : "Open menu");
            const icon = mobileMenuBtn.querySelector(".material-icons-round");
            if (icon) icon.textContent = open ? "close" : "menu";
        }

        mobileMenuBtn.setAttribute("aria-controls", "mobile-menu");
        mobileMenuBtn.setAttribute("aria-expanded", String(!mobileMenu.classList.contains("hidden")));

        mobileMenuBtn.addEventListener("click", () => {
            setMenuOpen(mobileMenu.classList.contains("hidden"));
        });

        // Close mobile menu when a link is clicked
        mobileMenu.querySelectorAll("a").forEach((link) => {
            link.addEventListener("click", () => setMenuOpen(false));
        });

        // Escape closes the menu and returns focus to its button.
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && !mobileMenu.classList.contains("hidden")) {
                setMenuOpen(false);
                mobileMenuBtn.focus();
            }
        });
    }

    // ===================== NAVBAR SCROLL EFFECT =====================
    function initNavbarScroll() {
        let lastScroll = 0;

        window.addEventListener("scroll", () => {
            const currentScroll = window.pageYOffset;

            if (currentScroll > 50) {
                navbar?.classList.add("nav-scrolled");
            } else {
                navbar?.classList.remove("nav-scrolled");
            }

            lastScroll = currentScroll;
        }, { passive: true });
    }

    // ===================== SCROLL REVEAL =====================
    function initScrollReveal() {
        const elements = document.querySelectorAll(".scroll-reveal");
        if (!elements.length) return;

        const observer = new IntersectionObserver(
            (entries) => {
                entries.forEach((entry) => {
                    if (entry.isIntersecting) {
                        // Respect the animation-delay set via inline style
                        const delay = entry.target.style.animationDelay || "0s";
                        const delayMs = parseFloat(delay) * 1000;

                        setTimeout(() => {
                            entry.target.classList.add("revealed");
                        }, delayMs);

                        observer.unobserve(entry.target);
                    }
                });
            },
            {
                threshold: 0.15,
                rootMargin: "0px 0px -50px 0px",
            }
        );

        elements.forEach((el) => observer.observe(el));
    }

    // ===================== COUNTER ANIMATION =====================
    function initCounters() {
        const counters = document.querySelectorAll(".counter");
        if (!counters.length) return;

        let hasAnimated = false;

        // Trigger counters when pre-order buttons are clicked
        const preorderButtons = document.querySelectorAll('a[href="#kickstarter"]');
        
        preorderButtons.forEach((button) => {
            button.addEventListener("click", () => {
                if (!hasAnimated) {
                    counters.forEach((counter) => animateCounter(counter));
                    hasAnimated = true;
                }
            });
        });
    }

    function animateCounter(el) {
        const target = parseInt(el.dataset.target, 10);
        const prefix = el.dataset.prefix || "";
        const suffix = el.dataset.suffix || "";
        const duration = 2000;
        const startTime = performance.now();

        function update(currentTime) {
            const elapsed = currentTime - startTime;
            const progress = Math.min(elapsed / duration, 1);

            // Ease out cubic
            const eased = 1 - Math.pow(1 - progress, 3);
            const current = Math.floor(eased * target);

            el.textContent = prefix + current.toLocaleString() + suffix;

            if (progress < 1) {
                requestAnimationFrame(update);
            } else {
                el.textContent = prefix + target.toLocaleString() + suffix;
            }
        }

        requestAnimationFrame(update);
    }

    // ===================== ACTIVE NAV HIGHLIGHTING =====================
    function initActiveNav() {
        const sections = document.querySelectorAll("section[id]");
        if (!sections.length || !navLinks.length) return;

        const observer = new IntersectionObserver(
            (entries) => {
                entries.forEach((entry) => {
                    if (entry.isIntersecting) {
                        const id = entry.target.getAttribute("id");
                        navLinks.forEach((link) => {
                            link.classList.toggle("active", link.getAttribute("href") === `#${id}`);
                        });
                    }
                });
            },
            {
                threshold: 0.3,
                rootMargin: "-80px 0px -40% 0px",
            }
        );

        sections.forEach((section) => observer.observe(section));
    }

    // ===================== VIDEO MODAL =====================
    function initVideoModal() {
        videoBtn?.addEventListener("click", () => {
            videoModal?.classList.remove("hidden");
            videoModal?.classList.add("flex");
            document.body.style.overflow = "hidden";
        });

        function closeVideoModal() {
            videoModal?.classList.add("hidden");
            videoModal?.classList.remove("flex");
            document.body.style.overflow = "";
        }

        closeModal?.addEventListener("click", closeVideoModal);

        videoModal?.addEventListener("click", (e) => {
            if (e.target === videoModal) {
                closeVideoModal();
            }
        });

        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && !videoModal?.classList.contains("hidden")) {
                closeVideoModal();
            }
        });
    }

    // ===================== SMOOTH SCROLL FOR ANCHOR LINKS =====================
    function initSmoothScroll() {
        document.querySelectorAll('a[href^="#"]').forEach((anchor) => {
            anchor.addEventListener("click", function (e) {
                const href = this.getAttribute("href");
                if (!href || href === "#") return;
                // Let the skip link jump normally, so keyboard focus moves into <main>.
                if (this.classList.contains("skip-link")) return;

                const target = document.querySelector(href);
                if (target) {
                    e.preventDefault();
                    
                    const headerBottom = navbar?.getBoundingClientRect().bottom || 80;
                    // Use layout positions so the scroll-reveal transform does not shift the destination.
                    let targetTop = 0;
                    for (let element = target; element; element = element.offsetParent) {
                        targetTop += element.offsetTop;
                    }
                    const targetPosition = targetTop - headerBottom;
                    
                    smoothScrollTo(targetPosition, 800);
                }
            });
        });
    }

    // Custom smooth scroll animation
    function smoothScrollTo(targetY, duration) {
        const startY = window.pageYOffset;
        const diff = targetY - startY;
        const startTime = performance.now();

        function easeInOutCubic(t) {
            return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        }

        function step(currentTime) {
            const elapsed = currentTime - startTime;
            const progress = Math.min(elapsed / duration, 1);
            const eased = easeInOutCubic(progress);

            // "instant" so the page's CSS scroll-behavior: smooth doesn't animate
            // each frame on top of this animation, which made it crawl.
            window.scrollTo({ top: startY + diff * eased, behavior: "instant" });

            if (progress < 1) {
                requestAnimationFrame(step);
            }
        }

        requestAnimationFrame(step);
    }

    // ===================== FAQ ACCORDION =====================
    function initFaqAccordion() {
        const faqItems = document.querySelectorAll(".faq-item");
        if (!faqItems.length) return;

        // Open or close one item. Closed answers are also hidden with `visibility`
        // (see .faq-content in styles.css), so their links can't be tabbed to or
        // read while collapsed, and aria-expanded tells screen readers the state.
        function setOpen(item, open) {
            const trigger = item.querySelector(".faq-trigger");
            const content = item.querySelector(".faq-content");
            if (!trigger || !content) return;
            item.classList.toggle("open", open);
            trigger.setAttribute("aria-expanded", String(open));
            content.style.maxHeight = open ? content.scrollHeight + "px" : "0";
        }

        faqItems.forEach((item, index) => {
            const trigger = item.querySelector(".faq-trigger");
            const content = item.querySelector(".faq-content");

            if (!trigger || !content) return;

            if (!content.id) content.id = `faq-panel-${index + 1}`;
            trigger.setAttribute("type", "button");
            trigger.setAttribute("aria-controls", content.id);

            // Ensure starts closed
            setOpen(item, false);

            trigger.addEventListener("click", (e) => {
                e.preventDefault();
                const isOpen = item.classList.contains("open");

                // Close all other items
                faqItems.forEach((otherItem) => {
                    if (otherItem !== item) setOpen(otherItem, false);
                });

                // Toggle current
                setOpen(item, !isOpen);
            });
        });
    }

    // ===================== HERO HOVER SYNC =====================
    function initHeroHoverSync() {
        const heroCard = document.getElementById("hero-card");
        const heroNote = document.getElementById("hero-note");

        if (!heroCard || !heroNote) return;

        heroCard.addEventListener("mouseenter", () => {
            heroNote.style.transform = "translateX(-50%) rotate(0deg)";
        });

        heroCard.addEventListener("mouseleave", () => {
            heroNote.style.transform = "translateX(-50%) rotate(-5deg)";
        });
    }

    // ===================== STICKY MOBILE ORDER BAR =====================
    // "Get the 2-Pack" bar that links to the order section. Shows once the hero order button has
    // scrolled up out of view, and hides while the order section or the footer is on screen.
    function initStickyCta() {
        const bar = document.getElementById("sticky-cta");
        const heroCta = document.getElementById("hero-cta");
        if (!bar || !heroCta || !("IntersectionObserver" in window)) return;

        const blockers = [document.getElementById("reserve"), document.querySelector("footer")].filter(Boolean);
        const visibleBlockers = new Set();
        let heroCtaPassed = false;

        function sync() {
            const show = heroCtaPassed && visibleBlockers.size === 0;
            bar.classList.toggle("is-visible", show);
            bar.setAttribute("aria-hidden", show ? "false" : "true");
            bar.inert = !show;
        }

        new IntersectionObserver((entries) => {
            entries.forEach((entry) => {
                // Passed = fully out of view above the viewport (not below it).
                heroCtaPassed = !entry.isIntersecting && entry.boundingClientRect.bottom <= 0;
            });
            sync();
        }).observe(heroCta);

        const blockerObserver = new IntersectionObserver((entries) => {
            entries.forEach((entry) => {
                if (entry.isIntersecting) visibleBlockers.add(entry.target);
                else visibleBlockers.delete(entry.target);
            });
            sync();
        });
        blockers.forEach((el) => blockerObserver.observe(el));
    }

    // ===================== INIT =====================
    function init() {
        initMobileMenu();
        initNavbarScroll();
        initScrollReveal();
        initCounters();
        initActiveNav();
        initVideoModal();
        initSmoothScroll();
        initFaqAccordion();
        initHeroHoverSync();
        initStickyCta();
    }

    // Run when DOM is ready
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();
document.addEventListener('DOMContentLoaded', () => {
    const form = document.getElementById('mailing-list-form');
    const emailInput = document.getElementById('email-input');
    const submitBtn = document.getElementById('submit-btn');
    const submitText = document.getElementById('submit-text');
    const messageDiv = document.getElementById('form-message');

    if (form) {
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const email = emailInput.value;

            if (!email || !email.includes('@')) return;

            // Loading state
            submitBtn.disabled = true;
            submitText.textContent = 'Subscribing...';
            submitBtn.classList.add('opacity-70');
            
            try {
                const response = await fetch('/api/subscribe', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email })
                });

                const data = await response.json();

                if (response.ok) {
                    messageDiv.textContent = 'Thanks for subscribing! We will keep you updated.';
                    messageDiv.classList.remove('text-red-500');
                    messageDiv.classList.add('text-green-500');
                    messageDiv.classList.remove('hidden');
                    emailInput.value = '';
                } else {
                    messageDiv.textContent = data.error || 'Something went wrong. Please try again.';
                    messageDiv.classList.remove('text-green-500');
                    messageDiv.classList.add('text-red-500');
                    messageDiv.classList.remove('hidden');
                }
            } catch (error) {
                messageDiv.textContent = 'Error connecting to the server. Please try again.';
                messageDiv.classList.remove('text-green-500');
                messageDiv.classList.add('text-red-500');
                messageDiv.classList.remove('hidden');
            } finally {
                // Reset state
                submitBtn.disabled = false;
                submitText.textContent = 'Get Notified';
                submitBtn.classList.remove('opacity-70');
                
                // Hide message after 5 seconds
                setTimeout(() => {
                    messageDiv.classList.add('hidden');
                }, 5000);
            }
        });
    }
});
