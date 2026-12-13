include $(TOPDIR)/rules.mk

PKG_NAME:=tomato-manager
PKG_VERSION:=0.1.0
PKG_RELEASE:=1
PKG_LICENSE:=ISC

include $(INCLUDE_DIR)/package.mk

TARGET_CPPFLAGS += -I$(STAGING_DIR)/usr/include
TARGET_LDFLAGS += -L$(STAGING_DIR)/usr/lib

define Package/tomato-manager
  SECTION:=net
  CATEGORY:=Network
  TITLE:=Independent Tomato-style OpenWrt manager (experimental)
  DEPENDS:=+uhttpd +uhttpd-mod-ubus +rpcd +libuci +libubus +libubox +libjson-c +libustream-mbedtls +px5g-mbedtls
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./src/* $(PKG_BUILD_DIR)/
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CPPFLAGS) $(TARGET_CFLAGS) -Wall -Wextra -o $(PKG_BUILD_DIR)/tomato.manager $(PKG_BUILD_DIR)/manager.c $(TARGET_LDFLAGS) -luci -lubus -lubox -lblobmsg_json -ljson-c
endef

define Package/tomato-manager/install
	$(INSTALL_DIR) $(1)/usr/libexec/rpcd $(1)/usr/share/rpcd/acl.d $(1)/www/tomato-manager $(1)/etc/init.d $(1)/etc/uci-defaults $(1)/etc/hotplug.d/iface
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/tomato.manager $(1)/usr/libexec/rpcd/tomato.manager
	$(INSTALL_DATA) ./files/acl.json $(1)/usr/share/rpcd/acl.d/tomato-manager.json
	$(INSTALL_DATA) ./files/www/* $(1)/www/tomato-manager/
	$(INSTALL_BIN) ./files/tomato-manager.init $(1)/etc/init.d/tomato-manager
	$(INSTALL_BIN) ./files/90-tomato-manager $(1)/etc/uci-defaults/90-tomato-manager
	$(INSTALL_DATA) ./files/iface.hotplug $(1)/etc/hotplug.d/iface/90-tomato-manager
endef

$(eval $(call BuildPackage,tomato-manager))
