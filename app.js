import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

const isConfigured = /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(SUPABASE_URL)
  && SUPABASE_ANON_KEY.length > 30
  && !SUPABASE_ANON_KEY.includes("TU_CLAVE");
const supabase = isConfigured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;
const $ = (selector) => document.querySelector(selector);
const serviceList = $("#service-list");
const searchForm = $("#search-form");
const resultsSummary = $("#results-summary");
const directoryNotice = $("#directory-notice");
const authDialog = $("#auth-dialog");
const profileDialog = $("#profile-dialog");
const profileForm = $("#profile-form");
const isAdminPage = new URLSearchParams(location.search).get("administracion") === "1";
const categoryCache = new Map();
const profileSteps = [...document.querySelectorAll("[data-profile-step]")];
let searchTimer;
let currentUser = null;
let currentProfile = null;
let authStateVersion = 0;
let profileRequestVersion = 0;
let authSubscription = null;
let resolveAuthStateReady;
const authStateReady = new Promise((resolve) => {
  resolveAuthStateReady = resolve;
});
let editingProfile = null;
let reportingProfileId = null;
let categoriesLoadFailed = false;
let activeProfileStep = 0;
let photoPreviewUrl = "";
let activeServiceProfile = null;
let adminProfiles = [];
let adminReports = [];

const escapeHTML = (value = "") => String(value).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]));

function profilePhotoUrl(profileId) {
  if (!isConfigured || !profileId) return "";
  const url = new URL("/functions/v1/profile-photo", SUPABASE_URL);
  url.searchParams.set("profile_id", profileId);
  return url.href;
}

function showNotice(message, type = "info") {
  directoryNotice.textContent = message;
  directoryNotice.className = `notice notice-${type}`;
  directoryNotice.hidden = false;
}

function updateAuthNavigation() {
  const signedIn = Boolean(currentUser);
  const isAdmin = currentUser?.app_metadata?.role === "admin";
  $("[data-open-auth]").hidden = signedIn || isAdminPage;
  $("#nav-admin").hidden = !isAdmin || isAdminPage;
  $("#nav-sign-out").hidden = !signedIn;
  $("#nav-my-account").hidden = !signedIn || isAdmin;
  $("#nav-my-services").hidden = !signedIn || isAdmin;
  document.querySelectorAll("[data-open-profile]").forEach((button) => {
    button.hidden = isAdminPage || isAdmin || (signedIn && currentProfile !== null);
  });
  if (isAdmin) {
    $("#community-banner-title").textContent = "Cuenta administrativa.";
    $("#community-cta-message").textContent = "Las cuentas administrativas no pueden publicar ni editar perfiles de servicio.";
    return;
  }
  $("#community-banner-title").textContent = !currentProfile
    ? "¿Tienes un servicio que compartir?"
    : currentProfile.status === "approved"
    ? "Tu servicio ya está en el directorio."
    : currentProfile.status === "rejected"
    ? "Consulta el estado de tu perfil."
    : "Ya recibimos tu solicitud.";
  $("#community-cta-message").textContent = !currentProfile
    ? "Haz que más personas te encuentren. Publica tu perfil gratis y conecta con tu comunidad."
    : currentProfile.status === "approved"
    ? "Puedes revisar o editar tu servicio desde Cuenta."
    : currentProfile.status === "rejected"
    ? "Tu perfil fue rechazado. Consulta los detalles desde Cuenta."
    : "Ya enviaste tu perfil. Consulta el estado o edítalo desde Cuenta.";
}

function clearAuthScopedUi() {
  for (const selector of ["#profile-dialog", "#report-dialog"]) {
    const dialog = $(selector);
    if (dialog.open) dialog.close();
  }
  profileForm.reset();
  resetPhotoPreview();
  setProfileStep(0);
  setProfileConsentsVisible(false);
  updateOtherLocalityVisibility();
  updatePhoneRequired();
  setProfileFormDisabled(false);
  editingProfile = null;
  $("#profile-title").textContent = "Publica tu servicio.";
  $("#profile-message").textContent = "";
  profileForm.querySelector('[type="submit"]').textContent = profileSubmitLabel();
  $("#admin-page-message").textContent = "";
  $("#admin-pending-list").textContent = "";
  $("#admin-approved-list").textContent = "";
  $("#admin-rejected-list").textContent = "";
  $("#admin-pending-count").textContent = "—";
  $("#admin-approved-count").textContent = "—";
  $("#admin-rejected-count").textContent = "—";
  $("#admin-reports-count").textContent = "—";
  $("#admin-approved-search").value = "";
  $("#admin-approved-search-status").textContent = "";
  adminProfiles = [];
  adminReports = [];
  $("#admin-reports-list").textContent = "";
  $("#report-form").reset();
  $("#report-message").textContent = "";
  reportingProfileId = null;
}

function showAccountStatus({
  state,
  message = "",
  badge = "",
  description = "",
  type = "info",
  actionLabel = "",
} = {}) {
  const status = $("#account-status");
  const action = $("#account-status-action");
  status.className = `account-status notice notice-${type}`;
  $("#account-state").textContent = state;
  $("#account-status-message").textContent = message;
  $("#account-status-badge").textContent = badge;
  $("#account-status-badge").hidden = !badge;
  $("#account-status-description").textContent = description;
  $("#account-status-description").hidden = !description;
  status.hidden = false;
  action.hidden = !actionLabel;
  action.textContent = actionLabel;
}

function renderAccountStatus(profile) {
  currentProfile = profile;
  updateAuthNavigation();
  if (!currentUser) {
    showAccountStatus({
      state: "Sin sesión",
      message: "Inicia sesión con Google para consultar tu perfil.",
      actionLabel: "Iniciar sesión con Google",
    });
    return;
  }
  if (currentUser.app_metadata?.role === "admin") {
    showAccountStatus({
      state: "Cuenta administrativa",
      message: "Esta cuenta no puede publicar ni editar perfiles de servicio.",
      description: "Los perfiles enviados antes de asignar el rol se conservan y deben revisarse desde otra cuenta administrativa.",
    });
    return;
  }
  if (profile === undefined) {
    showAccountStatus({
      state: "Sesión activa",
      message: "Cargando el estado de tu perfil…",
    });
    return;
  }
  if (!profile) {
    showAccountStatus({
      state: "Sesión activa",
      message: "Aún no has completado tu registro.",
      actionLabel: "Completar registro",
    });
    return;
  }
  if (profile.status === "pending") {
    showAccountStatus({
      state: "Sesión activa",
      message: "Tu perfil está pendiente de revisión",
      badge: "Pending",
      description: "Tu solicitud fue recibida. Podrás aparecer en el directorio cuando sea aprobada.",
      actionLabel: "Mi perfil",
    });
    return;
  }
  if (profile.status === "approved") {
    showAccountStatus({
      state: "Sesión activa",
      message: "Tu perfil ha sido aprobado",
      badge: "Approved",
      actionLabel: "Mi perfil",
    });
    return;
  }
  if (profile.status === "rejected") {
    showAccountStatus({
      state: "Sesión activa",
      message: "Tu perfil fue rechazado.",
      badge: "Rejected",
      description: "Edita tus datos desde Mi perfil para solicitar una nueva revisión.",
      actionLabel: "Mi perfil",
    });
    return;
  }
  showAccountStatus({
    state: "Sesión activa",
    message: "No se pudo determinar el estado de tu perfil.",
    type: "error",
  });
}

function openAccountAction() {
  if (!currentUser) {
    showAuth();
  } else if (currentProfile) {
    void openOwnProfile();
  } else {
    void openProfile();
  }
}

async function openOwnProfile() {
  if (!await requireAuth() || !currentUser || !currentProfile) return;
  const profile = currentProfile;
  const userId = currentUser.id;
  const expectedAuthVersion = authStateVersion;
  let signedPhotoUrl = "";
  if (profile.photo_path) {
    try {
      const { data, error } = await supabase.storage
        .from("service-photos")
        .createSignedUrl(profile.photo_path, 300);
      if (error) throw error;
      if (currentUser?.id !== userId || expectedAuthVersion !== authStateVersion) return;
      signedPhotoUrl = data.signedUrl;
    } catch (error) {
      if (currentUser?.id === userId && expectedAuthVersion === authStateVersion) {
        showAccountStatus({
          state: "Sesión activa",
          message: friendlyError(error, "No se pudo cargar la fotografía de tu perfil."),
          type: "error",
          actionLabel: "Mi perfil",
        });
      }
      return;
    }
  }
  if (currentUser?.id !== userId || expectedAuthVersion !== authStateVersion) return;
  showServiceDetails(profile.id, profile, signedPhotoUrl);
}

async function refreshOwnProfile(userId, expectedAuthVersion = authStateVersion) {
  const requestVersion = ++profileRequestVersion;
  if (currentUser?.id === userId) renderAccountStatus(undefined);
  try {
    const { data, error } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", userId)
      .maybeSingle();
    if (error) throw error;
    if (
      expectedAuthVersion !== authStateVersion ||
      requestVersion !== profileRequestVersion ||
      currentUser?.id !== userId
    ) {
      return { profile: null, error: null, stale: true };
    }
    renderAccountStatus(data);
    return { profile: data, error: null, stale: false };
  } catch (error) {
    if (
      expectedAuthVersion === authStateVersion &&
      requestVersion === profileRequestVersion &&
      currentUser?.id === userId
    ) {
      showAccountStatus({
        state: "Sesión activa",
        message: "No se pudo consultar el estado de tu perfil. Intenta actualizar la página.",
        type: "error",
      });
    }
    return { profile: null, error, stale: false };
  }
}

function getServiceStatus(service) {
  if (service.status) return service.status;
  if (currentProfile?.id === service.id) return currentProfile.status;
  return window.servicesById?.get(service.id) === service ? "approved" : "";
}

function showServiceDetails(id, profileOverride = null, signedPhotoUrl = "", isAdminPreview = false) {
  const service = profileOverride || window.servicesById?.get(id);
  if (!service) return;
  activeServiceProfile = service;
  if (!isAdminPreview && !location.pathname.startsWith("/servicio/")) {
    history.pushState({ serviceId: id }, "", `/servicio/${encodeURIComponent(id)}`);
  }
  const category = categoryCache.get(service.category_id) || "Servicio local";
  const isOwnProfile = currentUser?.id === service.id;
  const serviceStatus = getServiceStatus(service);
  const canShowPhone = service.show_phone || isOwnProfile;
  const canShowWhatsApp = service.show_whatsapp || isOwnProfile;
  const serviceName = escapeHTML(service.name);
  const phone = service.phone?.replace(/[^\d+]/g, "");
  const contactLinks = [
    canShowPhone && phone ? `<a class="button button-dark" href="tel:${escapeHTML(phone)}">Llamar ↗</a>` : "",
    canShowWhatsApp && service.whatsapp ? `<a class="button button-whatsapp" href="https://wa.me/${escapeHTML(service.whatsapp.replace(/\D/g, ""))}" target="_blank" rel="noopener noreferrer"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none"><path d="M20 11.6a8 8 0 0 1-11.8 7L4 20l1.4-4.1A8 8 0 1 1 20 11.6Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"></path><path d="M9 8.5c.3-.5.6-.4.8-.1l.8 1.4c.1.2.1.4-.1.6l-.5.5c.4.8 1 1.4 1.8 1.8l.5-.5c.2-.2.4-.2.6-.1l1.4.8c.3.2.3.5-.1.8-.5.5-1.1.7-1.8.5-2.1-.6-3.7-2.2-4.3-4.3-.2-.7 0-1.3.9-1.4Z" fill="currentColor"></path></svg> WhatsApp ↗</a>` : "",
    service.website && /^https?:\/\//i.test(service.website) ? `<a class="button button-light" href="${escapeHTML(service.website)}" target="_blank" rel="noopener noreferrer">Visitar sitio ↗</a>` : "",
  ].filter(Boolean).join("");
  const photoUrl = signedPhotoUrl || (service.photo_path && serviceStatus === "approved" ? profilePhotoUrl(service.id) : "");
  const image = photoUrl
    ? `<img class="detail-image" src="${escapeHTML(photoUrl)}" alt="Fotografía de ${serviceName}">`
    : `<div class="detail-image detail-placeholder" aria-hidden="true">${escapeHTML((service.name || "S").charAt(0).toUpperCase())}</div>`;
  const profileStatuses = {
    pending: "Pendiente de revisión",
    approved: "Aprobado",
    rejected: "Rechazado; puedes editarlo para solicitar otra revisión",
  };
  const profileStatus = (isOwnProfile || isAdminPreview) && profileStatuses[serviceStatus]
    ? `<p class="detail-profile-status">Estado: ${escapeHTML(profileStatuses[serviceStatus])}</p>`
    : "";
  const reportAction = isOwnProfile || isAdminPreview ? "" : `<div class="detail-report">
    <span>¿Notaste algo que debamos revisar?</span>
    <button class="text-button" type="button" data-report-profile="${escapeHTML(service.id)}">Reportar perfil</button>
  </div>`;
  const ownerActions = isOwnProfile && currentUser?.app_metadata?.role !== "admin"
    ? `<div class="detail-owner-actions">
        <button class="button button-dark" type="button" data-edit-own-profile="${escapeHTML(service.id)}">Editar mi perfil</button>
        <p>Los cambios se enviarán a revisión antes de que tu perfil aparezca en las búsquedas.</p>
        ${serviceStatus === "approved" ? `<button class="button button-danger" type="button" data-delete-own-profile="${escapeHTML(service.id)}">Eliminar mi perfil</button><p id="profile-delete-message" class="form-message" role="status" aria-live="polite"></p>` : ""}
      </div>`
    : "";
  const adminReviewActions = currentUser?.app_metadata?.role === "admin" && serviceStatus === "pending"
    ? `<div class="admin-actions"><button class="button button-dark" type="button" data-review="${escapeHTML(service.id)}" data-status="approved">Aprobar perfil</button><button class="button button-danger" type="button" data-review="${escapeHTML(service.id)}" data-status="rejected">Rechazar</button></div>`
    : "";
  const adminActions = currentUser?.app_metadata?.role === "admin"
    ? `<div class="detail-admin-actions">
        ${adminReviewActions}
        <button class="button button-danger" type="button" data-delete-profile="${escapeHTML(service.id)}">Eliminar perfil</button>
        <p id="profile-delete-message" class="form-message" role="status" aria-live="polite"></p>
      </div>`
    : "";
  $("#service-detail-content").innerHTML = `<div class="service-detail-layout">
    <main class="service-detail-main">
      <div class="detail-visual">${image}</div>
      <div class="detail-copy">
        <p class="eyebrow">${escapeHTML(category)}</p>
        <p class="detail-location"><span aria-hidden="true">⌖</span> ${escapeHTML(service.locality)}</p>
        <h2 id="service-detail-title">${serviceName}</h2>
        ${profileStatus}
        <h3 class="detail-section-title">Sobre este servicio</h3>
        <p class="detail-description">${escapeHTML(service.description)}</p>
      </div>
    </main>
    <aside class="service-detail-aside" aria-labelledby="detail-contact-title">
      <div class="detail-contact-card">
        <p class="eyebrow">CONTACTO</p>
        <h3 id="detail-contact-title">Conecta directamente</h3>
        <p class="detail-contact-intro">Comunícate con este servicio por los medios disponibles.</p>
        <div class="detail-actions">${contactLinks || '<p class="detail-no-contact">Este perfil no tiene datos de contacto públicos.</p>'}</div>
        <div class="detail-share-actions">
          <button class="button button-light" type="button" data-share-profile="${escapeHTML(service.id)}">Compartir perfil</button>
          <button class="button button-light" type="button" data-copy-profile="${escapeHTML(service.id)}">Copiar enlace</button>
        </div>
        <p id="detail-share-status" class="detail-share-status" role="status" aria-live="polite"></p>
        ${reportAction}
        ${ownerActions}
        ${adminActions}
      </div>
    </aside>
  </div>`;
  $("#service-dialog .service-back").textContent = isAdminPreview ? "← Volver a administración" : "← Volver al directorio";
  openDialog($("#service-dialog"));
}

async function deleteProfile(id, ownerRequest = false) {
  if (!supabase || !await requireAuth()) return;
  if (!currentUser) return;
  const isAdmin = currentUser.app_metadata?.role === "admin";
  const service = activeServiceProfile?.id === id
    ? activeServiceProfile
    : window.servicesById?.get(id);
  const serviceStatus = service ? getServiceStatus(service) : "";
  const isApprovedOwner = ownerRequest
    && !isAdmin
    && currentUser.id === id
    && serviceStatus === "approved";
  if (!isAdmin && !isApprovedOwner) {
    showAuth("Solo una cuenta administrativa o el propietario de un perfil aprobado puede eliminarlo.");
    return;
  }
  const message = $("#profile-delete-message");
  if (!service || !message) {
    showNotice("No se pudo encontrar el perfil que quieres eliminar.", "error");
    return;
  }
  const confirmation = isApprovedOwner
    ? `¿Deseas eliminar tu perfil "${service.name}"? Dejará de aparecer en el directorio y no podrás deshacer esta acción.`
    : `¿Eliminar permanentemente el perfil de "${service.name}" y sus reportes relacionados? Esta acción no se puede deshacer.`;
  if (!window.confirm(confirmation)) return;

  const button = $("#service-detail-content [data-delete-profile], #service-detail-content [data-delete-own-profile]");
  const userId = currentUser.id;
  const expectedAuthVersion = authStateVersion;
  setBusy(button, true, "Eliminando…");
  const notify = (text, type) => {
    if (isAdminPage) {
      $("#admin-page-message").textContent = text;
      $("#admin-page-message").classList.toggle("is-error", type === "error");
    } else {
      showNotice(text, type);
    }
  };
  let profileDeleted = false;
  try {
    const { data, error } = await supabase
      .from("profiles")
      .delete()
      .eq("id", id)
      .select("id")
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error("No se encontró el perfil para eliminar.");
    profileDeleted = true;

    let photoCleanupError = null;
    if (service.photo_path) {
      const { error: storageError } = await supabase.storage
        .from("service-photos")
        .remove([service.photo_path]);
      photoCleanupError = storageError;
    }

    $("#service-dialog").close();
    if (isAdmin && isAdminPage) {
      await loadAdminProfiles();
      $("#admin-page-message").textContent = "El perfil se eliminó correctamente.";
    } else {
      await loadServices();
    }
    if (isApprovedOwner) {
      const { error: refreshError } = await refreshOwnProfile(userId, expectedAuthVersion);
      if (refreshError) {
        notify("El perfil se eliminó, pero no se pudo actualizar el estado de tu cuenta.", "error");
        return;
      }
    }
    if (photoCleanupError) {
      notify("El perfil se eliminó, pero no se pudo eliminar su fotografía. Contacta al administrador del sistema.", "error");
    } else if (!isAdmin || !isAdminPage) {
      notify("El perfil se eliminó correctamente.", "info");
    }
  } catch (error) {
    if (profileDeleted) {
      $("#service-dialog").close();
      if (isAdmin && isAdminPage) await loadAdminProfiles();
      else await loadServices();
      notify("El perfil se eliminó, pero ocurrió un problema al limpiar su fotografía. Contacta al administrador del sistema.", "error");
    } else if (currentUser?.id === userId && expectedAuthVersion === authStateVersion) {
      message.textContent = friendlyError(error, "No se pudo eliminar el perfil. Inténtalo de nuevo.");
    }
  } finally {
    if ($("#service-dialog").open && currentUser?.id === userId && expectedAuthVersion === authStateVersion) {
      setBusy(button, false, "Eliminar perfil");
    }
  }
}

function profileShareUrl(id) {
  return `${window.location.origin}/servicio/${encodeURIComponent(id)}`;
}

async function shareProfile(id, copyOnly = false) {
  const url = profileShareUrl(id);
  const status = $("#detail-share-status");
  if (!copyOnly && navigator.share) {
    try {
      await navigator.share({
        title: activeServiceProfile?.name || "Perfil de Servicios Locales",
        text: "Consulta este servicio local",
        url,
      });
      if (status) status.textContent = "Perfil compartido.";
      return;
    } catch (error) {
      if (error?.name === "AbortError") return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    if (status) status.textContent = "Enlace copiado.";
  } catch {
    if (status) status.textContent = "Copia este enlace: " + url;
  }
}

function friendlyError(error, fallback) {
  const code = error?.code;
  if (code === "23505") return "Ya existe un perfil con esos datos.";
  if (code === "42501" || code === "PGRST301") return "No tienes permiso para realizar esta acción. Inicia sesión e inténtalo de nuevo.";
  if (code === "23503") return "La categoría seleccionada ya no está disponible. Actualiza la página e inténtalo de nuevo.";
  if (error?.name === "AbortError") return "La solicitud tardó demasiado. Comprueba tu conexión e inténtalo de nuevo.";
  return fallback;
}

async function submitReport(event) {
  event.preventDefault();
  const message = $("#report-message");
  if (!$("#report-form").reportValidity()) return;
  if (!await requireAuth()) return;
  const button = $("#report-form").querySelector('[type="submit"]');
  setBusy(button, true, "Enviando…");
  try {
    const { error } = await supabase.from("reports").insert({
      profile_id: reportingProfileId,
      reporter_id: currentUser.id,
      reason: $("#report-reason").value.trim(),
    });
    if (error) throw error;
    message.textContent = "Gracias. El equipo revisará tu reporte.";
    $("#report-form").reset();
    window.setTimeout(() => $("#report-dialog").close(), 1600);
  } catch (error) {
    message.textContent = friendlyError(error, "No se pudo enviar el reporte. Inténtalo de nuevo.");
  } finally {
    setBusy(button, false, "Enviar reporte ↗");
  }
}

function setBusy(element, busy, label) {
  element.disabled = busy;
  if (label) element.textContent = label;
}

function renderCards(services) {
  if (!services.length) {
    serviceList.innerHTML = '<div class="empty-state"><span aria-hidden="true">✳</span><h3>Aún no encontramos ese servicio.</h3><p>Prueba con otra búsqueda o localidad. ¡Quizá tu próximo favorito está por llegar!</p></div>';
    return;
  }
  serviceList.innerHTML = services.map((service) => {
    const category = categoryCache.get(service.category_id) || "Servicio local";
    const initial = escapeHTML((service.name || "S").trim().charAt(0).toUpperCase());
    const photoUrl = service.photo_path ? profilePhotoUrl(service.id) : "";
    const image = photoUrl
      ? `<img src="${escapeHTML(photoUrl)}" alt="" loading="lazy">`
      : `<span class="service-initial" aria-hidden="true">${initial}</span>`;
    return `<article class="service-card">
      <div class="card-image">${image}<span class="card-category">${escapeHTML(category)}</span></div>
      <div class="card-content"><p class="card-location"><span aria-hidden="true">⌖</span> ${escapeHTML(service.locality)}</p>
        <h3>${escapeHTML(service.name)}</h3><p class="card-description">${escapeHTML(service.description)}</p>
        <div class="card-footer"><span class="card-category-text">${escapeHTML(category)}</span><button class="card-contact" type="button" data-view-service="${escapeHTML(service.id)}" aria-haspopup="dialog">Ver perfil ↗</button></div>
      </div>
    </article>`;
  }).join("");
}

function sortServices(services) {
  return services.sort((a, b) => $("#sort-order").value === "name"
    ? a.name.localeCompare(b.name, "es", { sensitivity: "base" })
    : new Date(b.created_at) - new Date(a.created_at));
}

async function loadCategories() {
  if (!supabase) return;
  try {
    const { data, error } = await supabase.from("categories").select("id,name").eq("active", true).order("name");
    if (error) throw error;
    const selects = [$("#search-category"), $("#hero-search-category"), $("#profile-category")];
    const popular = $("#popular-categories");
    popular.textContent = "";
    const categoryIcons = {
      "Alimentos": "•",
      "Arte y diseño": "◌",
      "Belleza y bienestar": "✦",
      "Hogar y mantenimiento": "⌂",
      "Clases y asesorías": "◇",
      "Mascotas": "♡",
      "Salud": "+",
      "Otros": "••",
    };
    for (const category of data || []) {
      categoryCache.set(category.id, category.name);
      for (const select of selects) {
        const option = document.createElement("option");
        option.value = category.id;
        option.textContent = category.name;
        select.append(option);
      }
      if (popular && (data || []).indexOf(category) < 8) {
        popular.insertAdjacentHTML("beforeend", `<a class="category-card" href="#directorio" data-category-link="${escapeHTML(category.id)}"><span aria-hidden="true">${categoryIcons[category.name] || "○"}</span><strong>${escapeHTML(category.name)}</strong></a>`);
      }
    }
  } catch {
    categoriesLoadFailed = true;
    showNotice("No fue posible cargar las categorías. Intenta actualizar la página.", "error");
  }
}

async function loadServices() {
  if (!supabase) {
    serviceList.setAttribute("aria-busy", "false");
    resultsSummary.textContent = "Directorio listo para configurarse";
    renderCards([]);
    showNotice("Conecta un proyecto de Supabase para cargar el directorio. Consulta README.md para configurarlo.", "info");
    return;
  }
  serviceList.setAttribute("aria-busy", "true");
  const query = $("#search-query").value.trim();
  const locality = $("#search-locality").value.trim();
  const category = $("#search-category").value;
  try {
    let request = supabase.from("public_services").select("id,name,category_id,locality,description,phone,whatsapp,show_phone,show_whatsapp,website,photo_path,created_at");
    if (query) {
      const safeQuery = query.replace(/[,%()"'\\]/g, " ");
      request = request.or(`name.ilike.%${safeQuery}%,description.ilike.%${safeQuery}%`);
    }
    if (locality) request = request.ilike("locality", `%${locality.replace(/[,%()"'\\]/g, " ")}%`);
    if (category) request = request.eq("category_id", category);
    const { data, error } = await request.limit(100);
    if (error) throw error;
    const services = sortServices(data || []);
    window.servicesById = new Map(services.map((service) => [service.id, service]));
    resultsSummary.textContent = services.length === 1
      ? "1 servicio local encontrado"
      : `${services.length} servicios locales encontrados${services.length === 100 ? " · mostrando los primeros 100" : ""}`;
    if (!categoriesLoadFailed) directoryNotice.hidden = true;
    renderCards(services);
  } catch (error) {
    resultsSummary.textContent = "No se pudieron cargar los servicios";
    renderCards([]);
    showNotice(friendlyError(error, "No fue posible cargar los servicios. Intenta de nuevo en unos minutos."), "error");
  } finally {
    serviceList.setAttribute("aria-busy", "false");
  }
}

function openDialog(dialog) {
  if (!dialog.open) dialog.showModal();
  const close = dialog.querySelector(".dialog-close");
  close?.focus();
}

function showAuth(message = "") {
  $("#auth-message").textContent = message;
  openDialog(authDialog);
}

async function requireAuth() {
  if (!supabase) {
    showAuth("El acceso estará disponible cuando se configure Supabase.");
    return false;
  }
  await authStateReady;
  if (!currentUser) {
    showAuth("Inicia sesión para publicar o administrar un servicio.");
    return false;
  }
  return true;
}

function setProfileFormDisabled(disabled) {
  profileForm.querySelectorAll("input, select, textarea, button[type='submit']")
    .forEach((field) => {
      field.disabled = disabled;
    });
}

function setProfileConsentsVisible(visible) {
  $("#profile-consents").hidden = !visible;
  $("#profile-adult").required = visible;
  $("#profile-consent").required = visible;
  $("#profile-adult").setAttribute("aria-required", String(visible));
  $("#profile-consent").setAttribute("aria-required", String(visible));
}

function updateOtherLocalityVisibility() {
  const isOther = $("#profile-locality").value === "other";
  const otherLocality = $("#profile-locality-other");
  otherLocality.hidden = !isOther;
  otherLocality.required = isOther;
}

function updatePhoneRequired() {
  $("#profile-phone").required = $("#profile-show-whatsapp").checked;
}

function keepDigits(input, maxLength) {
  input.value = input.value.replace(/\D/g, "").slice(0, maxLength);
}

function populatePhoneFields(value) {
  const digits = String(value || "").replace(/\D/g, "");
  const nationalNumber = digits.startsWith("52") && digits.length > 10 ? digits.slice(2) : digits;
  $("#profile-phone").value = nationalNumber.slice(-10);
  updatePhoneRequired();
}

function phoneValue() {
  const number = $("#profile-phone").value;
  return number ? `+52 ${number}` : null;
}

function populateProfileForm(profile) {
  for (const field of ["name", "category_id", "description", "website"]) {
    const input = profileForm.elements.namedItem(field);
    if (input) input.value = profile[field] || "";
  }
  const locality = $("#profile-locality");
  if ([...locality.options].some((option) => option.value === profile.locality)) {
    locality.value = profile.locality;
  } else {
    locality.value = "other";
    $("#profile-locality-other").value = profile.locality || "";
  }
  updateOtherLocalityVisibility();
  const savedContact = profile.show_whatsapp && profile.whatsapp
    ? profile.whatsapp
    : profile.phone || profile.whatsapp;
  populatePhoneFields(savedContact);
  $("#profile-show-phone").checked = Boolean(profile.show_phone);
  $("#profile-show-whatsapp").checked = Boolean(profile.show_whatsapp && (profile.phone || profile.whatsapp));
  updatePhoneRequired();
}

function setProfileStep(step) {
  activeProfileStep = Math.max(0, Math.min(step, profileSteps.length - 1));
  profileSteps.forEach((section, index) => {
    section.hidden = index !== activeProfileStep;
    const indicator = $(`[data-step-indicator="${index}"]`);
    indicator.classList.toggle("is-current", index === activeProfileStep);
    indicator.classList.toggle("is-complete", index < activeProfileStep);
    if (index === activeProfileStep) indicator.setAttribute("aria-current", "step");
    else indicator.removeAttribute("aria-current");
  });
  if (profileDialog.open) {
    profileSteps[activeProfileStep].querySelector("input:not([type='checkbox']), select, textarea")?.focus();
  }
}

function validateProfileStep() {
  const step = profileSteps[activeProfileStep];
  const fields = [...step.querySelectorAll("input, select, textarea")];
  for (const field of fields) {
    if (!field.disabled && !field.reportValidity()) return false;
  }
  return true;
}

function resetPhotoPreview() {
  if (photoPreviewUrl) URL.revokeObjectURL(photoPreviewUrl);
  photoPreviewUrl = "";
  const preview = $("#profile-photo-preview");
  preview.textContent = "+";
  preview.classList.remove("has-image");
  $("#profile-upload").classList.remove("has-file");
  $("#profile-upload .profile-upload-copy strong").textContent = "Sube tu logo o una foto";
}

function updatePhotoPreview(file) {
  if (photoPreviewUrl) URL.revokeObjectURL(photoPreviewUrl);
  photoPreviewUrl = URL.createObjectURL(file);
  const preview = $("#profile-photo-preview");
  preview.innerHTML = `<img src="${escapeHTML(photoPreviewUrl)}" alt="">`;
  preview.classList.add("has-image");
  $("#profile-upload").classList.add("has-file");
  $("#profile-upload .profile-upload-copy strong").textContent = file.name;
}

function profileSubmitLabel() {
  if (editingProfile?.status === "rejected") return "Solicitar nueva revisión ↗";
  return editingProfile ? "Guardar cambios ↗" : "Enviar para revisión ↗";
}

async function openProfile() {
  if (!await requireAuth()) return;
  if (!currentUser) return;
  if (currentUser.app_metadata?.role === "admin") return;
  const userId = currentUser.id;
  const expectedAuthVersion = authStateVersion;
  editingProfile = null;
  setProfileFormDisabled(false);
  profileForm.reset();
  resetPhotoPreview();
  setProfileStep(0);
  setProfileConsentsVisible(true);
  updateOtherLocalityVisibility();
  updatePhoneRequired();
  $("#profile-title").textContent = "Publica tu servicio.";
  profileForm.querySelector('[type="submit"]').textContent = profileSubmitLabel();
  $("#profile-message").textContent = "Cargando tu perfil…";
  openDialog(profileDialog);
  const { profile, error, stale } = await refreshOwnProfile(userId);
  if (currentUser?.id !== userId || expectedAuthVersion !== authStateVersion) {
    return;
  }
  if (stale) {
    $("#profile-message").textContent = "El estado de tu perfil se está actualizando. Vuelve a abrir Cuenta.";
    return;
  }
  if (error) {
    $("#profile-message").textContent = friendlyError(error, "No se pudo cargar tu perfil. Comprueba tu conexión e inténtalo de nuevo.");
    return;
  }
  if (profile) {
    editingProfile = profile;
    $("#profile-title").textContent = "Edita tu servicio.";
    profileForm.querySelector('[type="submit"]').textContent = profileSubmitLabel();
    populateProfileForm(profile);
    setProfileConsentsVisible(true);
    if (profile.status === "rejected") {
      $("#profile-message").textContent = "Actualiza tu perfil para solicitar una nueva revisión.";
    }
  } else {
    setProfileConsentsVisible(true);
    $("#profile-message").textContent = "";
  }
}

async function saveProfile(event) {
  event.preventDefault();
  const message = $("#profile-message");
  message.textContent = "";
  if (activeProfileStep < profileSteps.length - 1) {
    if (validateProfileStep()) setProfileStep(activeProfileStep + 1);
    return;
  }
  if (currentUser?.app_metadata?.role === "admin") {
    message.textContent = "Las cuentas administrativas no pueden publicar ni editar perfiles de servicio.";
    return;
  }
  if (!validateProfileStep()) return;
  const photo = $("#profile-photo").files[0];
  if (photo) {
    const acceptedTypes = ["image/jpeg", "image/png", "image/webp"];
    if (!acceptedTypes.includes(photo.type) || photo.size > 3 * 1024 * 1024) {
      message.textContent = "La imagen debe ser JPEG, PNG o WebP y pesar máximo 3 MB.";
      return;
    }
  }
  if (!await requireAuth()) return;
  if (!currentUser) return;
  if (currentUser.app_metadata?.role === "admin") {
    message.textContent = "Las cuentas administrativas no pueden publicar ni editar perfiles de servicio.";
    return;
  }
  const expectedAuthVersion = authStateVersion;
  const submitButton = profileForm.querySelector('[type="submit"]');
  setBusy(submitButton, true, "Guardando…");
  const userId = currentUser.id;
  try {
    let photoPath = editingProfile?.photo_path || null;
    if (photo) {
      const ext = photo.type === "image/jpeg" ? "jpg" : photo.type.split("/")[1];
      const path = `${userId}/${crypto.randomUUID()}.${ext}`;
      const { error: uploadError } = await supabase.storage.from("service-photos").upload(path, photo, { contentType: photo.type, upsert: false });
      if (uploadError) throw uploadError;
      if (currentUser?.id !== userId || expectedAuthVersion !== authStateVersion) return;
      photoPath = path;
    }
    const payload = {
      id: userId,
      name: $("#profile-name").value.trim(),
      category_id: $("#profile-category").value,
      locality: ($("#profile-locality").value === "other"
        ? $("#profile-locality-other").value
        : $("#profile-locality").value).trim(),
      description: $("#profile-description").value.trim(),
      phone: phoneValue(),
      whatsapp: $("#profile-show-whatsapp").checked ? phoneValue() : null,
      show_phone: $("#profile-show-phone").checked,
      show_whatsapp: $("#profile-show-whatsapp").checked,
      website: $("#profile-website").value.trim() || null,
      photo_path: photoPath,
      adult_confirmed: $("#profile-adult").checked,
      terms_accepted: $("#profile-consent").checked,
      updated_at: new Date().toISOString(),
    };
    if (!editingProfile || editingProfile.status === "rejected") payload.status = "pending";
    const { error } = await supabase.from("profiles").upsert(payload);
    if (error) throw error;
    if (currentUser?.id !== userId || expectedAuthVersion !== authStateVersion) return;
    const { profile, error: refreshError, stale } = await refreshOwnProfile(userId);
    if (currentUser?.id !== userId || expectedAuthVersion !== authStateVersion) return;
    if (refreshError) {
      message.textContent = "Guardamos tu perfil, pero no pudimos actualizar el estado. Intenta actualizar la página.";
      return;
    }
    if (stale) {
      message.textContent = "Guardamos tu perfil, pero su estado se está actualizando. Vuelve a consultar Cuenta.";
      return;
    }
    if (!profile) {
      message.textContent = "Guardamos tu perfil, pero no pudimos encontrar el registro para mostrar su estado.";
      return;
    }
    if (profile.status !== "approved") {
      await loadServices();
      if (currentUser?.id !== userId || expectedAuthVersion !== authStateVersion) return;
    }
    editingProfile = profile;
    setProfileConsentsVisible(false);
    populateProfileForm(profile);
    message.textContent = profile.status === "pending"
      ? "Tu perfil se guardó y está pendiente de revisión."
      : "Tu perfil se guardó correctamente.";
    window.setTimeout(() => {
      if (!profileDialog.open) return;
      profileDialog.close();
      void openOwnProfile();
    }, 2200);
  } catch (error) {
    if (currentUser?.id === userId && expectedAuthVersion === authStateVersion) {
      message.textContent = friendlyError(error, "No se pudo guardar el perfil. Revisa tu conexión e inténtalo de nuevo.");
    }
  } finally {
    if (currentUser?.id === userId && expectedAuthVersion === authStateVersion) {
      setBusy(submitButton, false, profileSubmitLabel());
    }
  }
}

async function signInWithGoogle() {
  if (!supabase) {
    $("#auth-message").textContent = "Configura primero la URL y la clave pública de Supabase.";
    return;
  }
  try {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: window.location.origin },
    });
    if (error) $("#auth-message").textContent = friendlyError(error, "No se pudo iniciar sesión. Inténtalo de nuevo.");
  } catch {
    $("#auth-message").textContent = "No se pudo iniciar sesión. Comprueba tu conexión e inténtalo de nuevo.";
  }
}

async function signOut() {
  const button = $("#nav-sign-out");
  setBusy(button, true, "Cerrando sesión…");
  try {
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
  } catch (error) {
    showNotice(friendlyError(error, "No se pudo cerrar la sesión. Inténtalo de nuevo."), "error");
  } finally {
    setBusy(button, false, "Cerrar sesión");
  }
}

function initializeAuth() {
  if (!supabase) {
    updateAuthNavigation();
    renderAccountStatus(null);
    resolveAuthStateReady();
    return;
  }
  if (authSubscription) return;

  const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
    const previousUserId = currentUser?.id;
    currentUser = session?.user || null;
    updateAuthNavigation();
    resolveAuthStateReady();

    if (!currentUser) {
      if (previousUserId) clearAuthScopedUi();
      authStateVersion += 1;
      profileRequestVersion += 1;
      renderAccountStatus(null);
      if (isAdminPage) $("#admin-page-message").textContent = "Has cerrado sesión. Inicia sesión con una cuenta administrativa para continuar.";
      return;
    }

    if (previousUserId && previousUserId !== currentUser.id) {
      clearAuthScopedUi();
    }
    const refreshProfile = previousUserId !== currentUser.id
      || ["INITIAL_SESSION", "SIGNED_IN", "USER_UPDATED"].includes(event);
    if (isAdminPage && event === "SIGNED_IN") queueMicrotask(() => { void loadAdminProfiles(); });
    if (!refreshProfile) return;

    authStateVersion += 1;
    const userId = currentUser.id;
    const expectedAuthVersion = authStateVersion;
    renderAccountStatus(undefined);
    queueMicrotask(() => {
      void refreshOwnProfile(userId, expectedAuthVersion);
    });
  });
  authSubscription = subscription;
}

function openAdmin() {
  if (!currentUser || currentUser.app_metadata?.role !== "admin") {
    showAuth("No tienes permisos para acceder al panel de administración.");
    return;
  }
  if (!isAdminPage) {
    const adminUrl = new URL(location.href);
    adminUrl.searchParams.set("administracion", "1");
    window.open(adminUrl.href, "_blank", "noopener");
    return;
  }
  void loadAdminProfiles();
}

function renderAdminCard(profile, canReview) {
  const category = categoryCache.get(profile.category_id) || "Servicio local";
  const isPending = profile.status === "pending";
  const preview = `<button class="button button-light" type="button" data-admin-preview="${escapeHTML(profile.id)}">Vista previa</button>`;
  const actions = isPending
    ? `<div class="admin-actions">${preview}${canReview
      ? `<button class="button button-dark" type="button" data-review="${escapeHTML(profile.id)}" data-status="approved">Aprobar perfil</button><button class="button button-danger" type="button" data-review="${escapeHTML(profile.id)}" data-status="rejected">Rechazar</button>`
      : '<span class="admin-approved-badge">Requiere otra cuenta administrativa</span>'}</div>`
    : `<div class="admin-actions">${preview}<span class="admin-approved-badge">Visible en el directorio</span></div>`;
  return `<article class="admin-card">
    <div class="admin-card-heading"><span class="admin-card-category">${escapeHTML(category)}</span><span class="admin-card-location">${escapeHTML(profile.locality)}</span></div>
    <h3>${escapeHTML(profile.name)}</h3><p>${escapeHTML(profile.description)}</p>
    ${actions}
  </article>`;
}

async function openAdminPreview(id) {
  const profile = adminProfiles.find((item) => item.id === id);
  if (!profile || !currentUser || currentUser.app_metadata?.role !== "admin") return;
  const userId = currentUser.id;
  const expectedAuthVersion = authStateVersion;
  let signedPhotoUrl = "";
  if (profile.photo_path) {
    try {
      const { data, error } = await supabase.storage
        .from("service-photos")
        .createSignedUrl(profile.photo_path, 300);
      if (error) throw error;
      if (currentUser?.id !== userId || expectedAuthVersion !== authStateVersion) return;
      signedPhotoUrl = data.signedUrl;
    } catch (error) {
      if (currentUser?.id !== userId || expectedAuthVersion !== authStateVersion) return;
      $("#admin-page-message").textContent = friendlyError(error, "No se pudo cargar la imagen de este perfil.");
    }
  }
  if (currentUser?.id !== userId || expectedAuthVersion !== authStateVersion) return;
  showServiceDetails(profile.id, profile, signedPhotoUrl, true);
}

function normalizeAdminSearch(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("es");
}

function renderApprovedAdminProfiles() {
  const approved = adminProfiles.filter((profile) => profile.status === "approved");
  const query = normalizeAdminSearch($("#admin-approved-search").value.trim());
  const matches = approved.filter((profile) => [
    profile.name,
    profile.locality,
    categoryCache.get(profile.category_id),
  ].some((value) => normalizeAdminSearch(value).includes(query)));
  $("#admin-approved-search-status").textContent = query
    ? `${matches.length} perfiles coinciden con la búsqueda.`
    : `${approved.length} perfiles aprobados.`;
  $("#admin-approved-list").innerHTML = matches.length
    ? matches.map((profile) => renderAdminCard(profile, false)).join("")
    : approved.length
      ? '<div class="admin-empty"><span aria-hidden="true">⌕</span><h3>No hay coincidencias</h3><p>Prueba con otro nombre, categoría o localidad.</p></div>'
      : '<div class="admin-empty"><span aria-hidden="true">✳</span><h3>Aún no hay perfiles</h3><p>Los perfiles que apruebes aparecerán aquí.</p></div>';
}

function renderAdminReports() {
  const list = $("#admin-reports-list");
  $("#admin-reports-count").textContent = adminReports.length;
  list.innerHTML = adminReports.length
    ? adminReports.map((report) => {
      const profile = adminProfiles.find((item) => item.id === report.profile_id);
      const date = new Intl.DateTimeFormat("es-MX", {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(report.created_at));
      const profileStatus = profile
        ? { pending: "Pendiente", approved: "Aprobado", rejected: "Rechazado" }[profile.status] || "Estado desconocido"
        : "Perfil no disponible";
      return `<article class="admin-card">
        <div class="admin-card-heading"><span class="admin-card-category">Reporte</span><span class="admin-card-location">${escapeHTML(date)}</span></div>
        <h3>${escapeHTML(profile?.name || "Perfil no disponible")}</h3>
        <p>${escapeHTML(report.reason)}</p>
        <div class="admin-actions">${profile
          ? `<span class="admin-approved-badge">${escapeHTML(profileStatus)}</span><button class="button button-light" type="button" data-admin-preview="${escapeHTML(profile.id)}">Ver perfil</button>`
          : `<span class="admin-approved-badge">${escapeHTML(profileStatus)}</span>`}</div>
      </article>`;
    }).join("")
    : '<div class="admin-empty"><span aria-hidden="true">✓</span><h3>No hay reportes</h3><p>Los nuevos reportes de perfiles aparecerán aquí.</p></div>';
}

async function loadAdminProfiles() {
  const message = $("#admin-page-message");
  if (!supabase || !await requireAuth()) {
    message.textContent = "Inicia sesión con una cuenta administrativa para ver los perfiles.";
    return;
  }
  if (!currentUser || currentUser.app_metadata?.role !== "admin") {
    message.textContent = "Esta vista está disponible únicamente para cuentas administrativas.";
    return;
  }
  const userId = currentUser.id;
  const expectedAuthVersion = authStateVersion;
  message.textContent = "Cargando perfiles…";
  adminProfiles = [];
  $("#admin-pending-list").textContent = "";
  $("#admin-approved-list").textContent = "";
  $("#admin-rejected-list").textContent = "";
  $("#admin-approved-search-status").textContent = "";
  $("#admin-pending-count").textContent = "—";
  $("#admin-approved-count").textContent = "—";
  $("#admin-rejected-count").textContent = "—";
  $("#admin-reports-count").textContent = "—";
  $("#admin-reports-list").textContent = "";
  let reportsLoadFailed = false;
  try {
    const [profilesResult, reportsResult] = await Promise.all([
      supabase
        .from("profiles")
        .select("id,name,category_id,locality,description,phone,whatsapp,show_phone,show_whatsapp,website,photo_path,status,created_at")
        .in("status", ["pending", "approved", "rejected"])
        .order("created_at", { ascending: false }),
      supabase
        .from("reports")
        .select("id,profile_id,reason,created_at")
        .order("created_at", { ascending: false }),
    ]);
    if (profilesResult.error) throw profilesResult.error;
    if (currentUser?.id !== userId || expectedAuthVersion !== authStateVersion) return;
    adminProfiles = profilesResult.data || [];
    const pending = adminProfiles.filter((profile) => profile.status === "pending");
    const approved = adminProfiles.filter((profile) => profile.status === "approved");
    const rejected = adminProfiles.filter((profile) => profile.status === "rejected");
    $("#admin-pending-count").textContent = pending.length;
    $("#admin-approved-count").textContent = approved.length;
    $("#admin-rejected-count").textContent = rejected.length;
    $("#admin-pending-list").innerHTML = pending.length
      ? pending.map((profile) => renderAdminCard(profile, profile.id !== userId)).join("")
      : '<div class="admin-empty"><span aria-hidden="true">✓</span><h3>Todo al día</h3><p>No hay solicitudes pendientes de revisión.</p></div>';
    $("#admin-rejected-list").innerHTML = rejected.length
      ? rejected.map((profile) => renderAdminCard(profile, false)).join("")
      : '<div class="admin-empty"><span aria-hidden="true">✓</span><h3>Sin rechazos</h3><p>No hay publicaciones rechazadas.</p></div>';
    renderApprovedAdminProfiles();
    if (reportsResult.error) {
      reportsLoadFailed = true;
      throw reportsResult.error;
    }
    adminReports = reportsResult.data || [];
    renderAdminReports();
    message.textContent = `${pending.length + approved.length + rejected.length} perfiles y ${adminReports.length} reportes`;
  } catch (error) {
    if (currentUser?.id === userId && expectedAuthVersion === authStateVersion) {
      adminReports = [];
      $("#admin-reports-count").textContent = "—";
      if (reportsLoadFailed) {
        $("#admin-reports-list").innerHTML = '<div class="admin-empty"><span aria-hidden="true">!</span><h3>No se pudieron cargar los reportes</h3><p>Comprueba los permisos y vuelve a ejecutar supabase/schema.sql.</p></div>';
      }
      message.textContent = friendlyError(
        error,
        reportsLoadFailed
          ? "No se pudieron cargar los reportes. Vuelve a ejecutar supabase/schema.sql."
          : "No se pudieron cargar los perfiles.",
      );
    }
  }
}

async function reviewProfile(id, status) {
  if (!supabase || !await requireAuth()) return;
  if (!currentUser || currentUser.app_metadata?.role !== "admin") {
    showAuth("No tienes permisos para revisar perfiles.");
    return;
  }
  if (id === currentUser?.id) {
    $("#admin-page-message").textContent = "No puedes revisar tu propio perfil.";
    return;
  }
  if (!["approved", "rejected"].includes(status)) return;
  const userId = currentUser?.id;
  const expectedAuthVersion = authStateVersion;
  try {
    const { error } = await supabase.from("profiles").update({ status, updated_at: new Date().toISOString() }).eq("id", id);
    if (error) throw error;
    if (currentUser?.id !== userId || expectedAuthVersion !== authStateVersion) return;
    if ($("#service-dialog").open) $("#service-dialog").close();
    await loadAdminProfiles();
  } catch (error) {
    if (currentUser?.id === userId && expectedAuthVersion === authStateVersion) {
      $("#admin-page-message").textContent = friendlyError(error, "No fue posible actualizar el perfil.");
    }
  }
}

function initMenu() {
  const toggle = $(".menu-toggle");
  const nav = $("#primary-nav");
  const accountToggle = $("#account-status-toggle");
  const accountPanel = $("#account-status-wrap");
  const closeAccountPanel = () => {
    accountPanel.hidden = true;
    accountToggle.setAttribute("aria-expanded", "false");
  };

  accountToggle.addEventListener("click", () => {
    const expanded = accountToggle.getAttribute("aria-expanded") === "true";
    accountToggle.setAttribute("aria-expanded", String(!expanded));
    accountPanel.hidden = expanded;
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".account-menu")) closeAccountPanel();
  });

  toggle.addEventListener("click", () => {
    const expanded = toggle.getAttribute("aria-expanded") === "true";
    toggle.setAttribute("aria-expanded", String(!expanded));
    toggle.setAttribute("aria-label", expanded ? "Abrir menú" : "Cerrar menú");
    nav.classList.toggle("nav-open", !expanded);
  });
  nav.addEventListener("click", (event) => {
    if (event.target.closest("#account-status-action")) closeAccountPanel();
    if (event.target.closest("a") || (event.target.closest("button") && !event.target.closest("#account-status-toggle"))) {
      nav.classList.remove("nav-open");
      toggle.setAttribute("aria-expanded", "false");
      toggle.setAttribute("aria-label", "Abrir menú");
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (!accountPanel.hidden) {
        closeAccountPanel();
        accountToggle.focus();
      } else if (nav.classList.contains("nav-open")) {
        nav.classList.remove("nav-open");
        toggle.setAttribute("aria-expanded", "false");
        toggle.setAttribute("aria-label", "Abrir menú");
        toggle.focus();
      }
    }
  });
}

searchForm.addEventListener("submit", (event) => {
  event.preventDefault();
  loadServices();
});
$("#hero-search-form").addEventListener("submit", (event) => {
  event.preventDefault();
  $("#search-query").value = $("#hero-search-query").value;
  $("#search-locality").value = $("#hero-search-locality").value;
  $("#search-category").value = $("#hero-search-category").value;
  void loadServices();
  $("#directorio").scrollIntoView({ behavior: "smooth", block: "start" });
});
document.addEventListener("click", (event) => {
  const categoryLink = event.target.closest("[data-category-link]");
  if (!categoryLink) return;
  event.preventDefault();
  $("#search-category").value = categoryLink.dataset.categoryLink;
  $("#hero-search-category").value = categoryLink.dataset.categoryLink;
  void loadServices();
  $("#directorio").scrollIntoView({ behavior: "smooth", block: "start" });
});
$("#search-query").addEventListener("input", () => {
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(loadServices, 300);
});
$("#search-locality").addEventListener("input", () => {
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(loadServices, 300);
});
$("#search-category").addEventListener("change", loadServices);
$("#sort-order").addEventListener("change", loadServices);
$("#clear-filters").addEventListener("click", () => {
  searchForm.reset();
  loadServices();
});
document.querySelectorAll("[data-open-auth]").forEach((el) => el.addEventListener("click", (event) => {
  event.preventDefault();
  showAuth();
}));
document.querySelectorAll("[data-open-profile]").forEach((el) => el.addEventListener("click", openProfile));
$("#nav-admin").addEventListener("click", openAdmin);
$("#nav-sign-out").addEventListener("click", signOut);
$("#nav-my-services").addEventListener("click", () => { void openOwnProfile(); });
$("#account-status-action").addEventListener("click", openAccountAction);
$("#google-login").addEventListener("click", signInWithGoogle);
profileForm.addEventListener("submit", saveProfile);
profileForm.addEventListener("click", (event) => {
  const next = event.target.closest("[data-profile-next]");
  const back = event.target.closest("[data-profile-back]");
  if (next && validateProfileStep()) {
    setProfileStep(activeProfileStep + 1);
    $("#profile-message").textContent = "";
  } else if (back) {
    setProfileStep(activeProfileStep - 1);
  }
});
$("#profile-locality").addEventListener("change", updateOtherLocalityVisibility);
$("#profile-phone").addEventListener("input", () => keepDigits($("#profile-phone"), 10));
$("#profile-show-whatsapp").addEventListener("change", updatePhoneRequired);
$("#profile-photo").addEventListener("change", (event) => {
  const [file] = event.target.files;
  if (file) updatePhotoPreview(file);
  else resetPhotoPreview();
});
$("#profile-upload").addEventListener("dragover", (event) => {
  event.preventDefault();
  event.currentTarget.classList.add("is-dragging");
});
$("#profile-upload").addEventListener("dragleave", (event) => {
  if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.classList.remove("is-dragging");
});
$("#profile-upload").addEventListener("drop", (event) => {
  event.preventDefault();
  event.currentTarget.classList.remove("is-dragging");
  const [file] = event.dataTransfer.files;
  if (!file) return;
  const transfer = new DataTransfer();
  transfer.items.add(file);
  $("#profile-photo").files = transfer.files;
  updatePhotoPreview(file);
});
document.addEventListener("click", (event) => {
  const previewButton = event.target.closest("[data-admin-preview]");
  if (previewButton) {
    void openAdminPreview(previewButton.dataset.adminPreview);
    return;
  }
  const button = event.target.closest("[data-review]");
  if (button) reviewProfile(button.dataset.review, button.dataset.status);
});
document.querySelectorAll("[data-admin-tab]").forEach((tab) => tab.addEventListener("click", () => {
  const selected = tab.dataset.adminTab;
  document.querySelectorAll("[data-admin-tab]").forEach((item) => {
    const active = item.dataset.adminTab === selected;
    item.classList.toggle("is-active", active);
    item.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll(".admin-panel").forEach((panel) => {
    panel.hidden = panel.id !== `admin-panel-${selected}`;
  });
}));
$("#admin-refresh").addEventListener("click", loadAdminProfiles);
$("#admin-approved-search").addEventListener("input", renderApprovedAdminProfiles);
serviceList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-view-service]");
  if (button) showServiceDetails(button.dataset.viewService);
});
$("#service-detail-content").addEventListener("click", (event) => {
  const shareButton = event.target.closest("[data-share-profile]");
  if (shareButton) {
    void shareProfile(shareButton.dataset.shareProfile);
    return;
  }
  const copyButton = event.target.closest("[data-copy-profile]");
  if (copyButton) {
    void shareProfile(copyButton.dataset.copyProfile, true);
    return;
  }
  const deleteButton = event.target.closest("[data-delete-profile]");
  if (deleteButton) {
    void deleteProfile(deleteButton.dataset.deleteProfile);
    return;
  }
  const ownerDeleteButton = event.target.closest("[data-delete-own-profile]");
  if (ownerDeleteButton) {
    void deleteProfile(ownerDeleteButton.dataset.deleteOwnProfile, true);
    return;
  }
  const editButton = event.target.closest("[data-edit-own-profile]");
  if (editButton) {
    $("#service-dialog").close();
    void openProfile();
    return;
  }
  const reportButton = event.target.closest("[data-report-profile]");
  if (!reportButton) return;
  reportingProfileId = reportButton.dataset.reportProfile;
  $("#report-form").reset();
  $("#report-message").textContent = "";
  openDialog($("#report-dialog"));
});
$("#report-form").addEventListener("submit", submitReport);
document.querySelectorAll("dialog").forEach((dialog) => {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
});
$("#service-dialog").addEventListener("close", () => {
  if (location.pathname.startsWith("/servicio/")) {
    history.replaceState({}, "", "/");
  }
});
window.addEventListener("popstate", () => {
  if ($("#service-dialog").open) $("#service-dialog").close();
});
async function openSharedService() {
  const match = location.pathname.match(/^\/servicio\/([^/]+)\/?$/);
  if (!match || !supabase) return;
  const id = decodeURIComponent(match[1]);
  try {
    const { data, error } = await supabase
      .from("public_services")
      .select("id,name,category_id,locality,description,phone,whatsapp,show_phone,show_whatsapp,website,photo_path,created_at")
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      showNotice("Este perfil no está disponible o todavía no ha sido aprobado.", "error");
      return;
    }
    showServiceDetails(data.id, data);
  } catch (error) {
    showNotice(friendlyError(error, "No se pudo cargar este perfil. Intenta nuevamente."), "error");
  }
}

window.openServicesAdmin = openAdmin;
$("#current-year").textContent = new Date().getFullYear();
initMenu();
initializeAuth();
if (isAdminPage) {
  $("#admin-page").hidden = false;
  $("#directorio").hidden = true;
  $("#como-funciona").hidden = true;
  $(".hero").hidden = true;
  $(".site-footer").hidden = true;
  $(".menu-toggle").hidden = true;
  $("#primary-nav").classList.add("admin-nav");
  document.querySelectorAll("#primary-nav > a, #primary-nav > .account-menu, #primary-nav > [data-open-profile], #primary-nav > [data-open-auth]")
    .forEach((item) => { item.hidden = true; });
  if (!supabase) {
    $("#admin-page-message").textContent = "La administración estará disponible cuando se configure Supabase.";
  } else {
    authStateReady.then(() => {
      if (currentUser) void loadAdminProfiles();
      else {
        $("#admin-page-message").textContent = "Inicia sesión con una cuenta administrativa para continuar.";
        showAuth("Inicia sesión con la cuenta administrativa que abrió este panel.");
      }
    });
  }
}
loadCategories().then(() => {
  if (!isAdminPage) {
    return loadServices().then(() => openSharedService());
  }
}).catch(() => {
  showNotice("No fue posible conectar con el directorio. Intenta actualizar la página.", "error");
});
