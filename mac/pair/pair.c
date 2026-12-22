// Tells a Sony camera which computer "Send to Computer" may talk to, once, over USB.
// The camera must be connected as Mass Storage. Usage: pair <32 hex digits>
// It sends one Sony command (0x7A) with an 8 KB block holding the computer's ID and name,
// the way sony-pm-alt documented it. Nothing on the memory card is touched.
#include <libusb.h>
#include <stdio.h>
#include <string.h>

static int fail(const char *m, int r) { printf("ERROR %s%s%s\n", m, r ? ": " : "", r ? libusb_error_name(r) : ""); return 1; }

int main(int argc, char **argv) {
    unsigned char id[16], block[8192] = {0}, cbw[31] = {0}, csw[13] = {0};
    if (argc != 2 || strlen(argv[1]) != 32) return fail("bad id", 0);
    for (int i = 0; i < 16; i++) { unsigned v; if (sscanf(argv[1] + i * 2, "%2x", &v) != 1) return fail("bad id", 0); id[i] = (unsigned char)v; }

    libusb_context *ctx; libusb_device **list; libusb_device_handle *h = NULL; int r, n = 0, wrong = 0, iface = 0, in = 0, out = 0;
    if ((r = libusb_init(&ctx))) return fail("usb", r);
    ssize_t count = libusb_get_device_list(ctx, &list);
    for (ssize_t i = 0; i < count && !h; i++) {
        struct libusb_device_descriptor d; struct libusb_config_descriptor *c;
        if (libusb_get_device_descriptor(list[i], &d) || d.idVendor != 0x054c || libusb_get_active_config_descriptor(list[i], &c)) continue;
        in = out = 0;
        for (int k = 0; k < c->bNumInterfaces && !(in && out); k++) {
            const struct libusb_interface_descriptor *a = &c->interface[k].altsetting[0];
            if (a->bInterfaceClass != LIBUSB_CLASS_MASS_STORAGE || a->bInterfaceProtocol != 0x50) { if (a->bInterfaceClass == LIBUSB_CLASS_IMAGE) wrong = 1; continue; }
            iface = a->bInterfaceNumber;
            for (int e = 0; e < a->bNumEndpoints; e++) if ((a->endpoint[e].bmAttributes & 3) == LIBUSB_TRANSFER_TYPE_BULK) { if (a->endpoint[e].bEndpointAddress & 0x80) in = a->endpoint[e].bEndpointAddress; else out = a->endpoint[e].bEndpointAddress; }
        }
        libusb_free_config_descriptor(c);
        if (in && out && (r = libusb_open(list[i], &h))) return fail("open", r);
    }
    if (!h) return fail(wrong ? "mode" : "none", 0);

    if (libusb_kernel_driver_active(h, iface) == 1 && (r = libusb_detach_kernel_driver(h, iface))) return fail("detach", r);
    if ((r = libusb_claim_interface(h, iface))) return fail("claim", r);

    static const unsigned char head[] = {0x25, 0x01, 0, 0, 0x08}, size[] = {0x10, 0, 0, 0}, name[] = "A7S Mac";
    memcpy(block, head, 5); for (int i = 0; i < 7; i++) block[17 + i * 2] = name[i];
    memcpy(block + 177, size, 4); memcpy(block + 181, id, 16);
    memcpy(cbw, "USBC", 4); memcpy(cbw + 4, "A7S1", 4); cbw[9] = 0x20; /* 8192 */ cbw[14] = 9; cbw[15] = 0x7a; cbw[16] = 0x04;

    r = libusb_bulk_transfer(h, out, cbw, 31, &n, 3000);
    if (!r) r = libusb_bulk_transfer(h, out, block, sizeof block, &n, 5000);
    if (r) fail("send", r);
    else {
        r = libusb_bulk_transfer(h, in, csw, 13, &n, 5000);
        if (r == LIBUSB_ERROR_PIPE) { libusb_clear_halt(h, in); r = libusb_bulk_transfer(h, in, csw, 13, &n, 5000); }
        if (r) fail("answer", r); else if (n != 13 || memcmp(csw, "USBSA7S1", 8) || csw[12]) r = fail("refused", 0); else printf("OK\n");
    }
    libusb_release_interface(h, iface); libusb_attach_kernel_driver(h, iface); libusb_close(h); libusb_free_device_list(list, 1); libusb_exit(ctx);
    return r != 0;
}
