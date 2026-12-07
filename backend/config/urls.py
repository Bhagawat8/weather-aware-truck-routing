"""Root URL configuration for Weather-Aware Truck Routing."""
from django.contrib import admin
from django.urls import include, path, re_path

from routing_app.views import serve_favicon, serve_frontend_asset, serve_root_or_spa

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/", include("routing_app.urls")),
    path("favicon.ico", serve_favicon, name="favicon"),
    re_path(r"^assets/(?P<asset_path>.+)$", serve_frontend_asset, name="frontend-assets"),
    path("", serve_root_or_spa, name="root-spa-or-api"),
    re_path(r"^(?!admin/|api/|static/|assets/|favicon\.ico$).*$", serve_root_or_spa, name="spa-fallback"),
]
