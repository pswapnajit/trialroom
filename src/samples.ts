// The demo catalogue. Every image was generated for this project (fictional people, unbranded garments).
export interface Sample { id: string; path: string; title: string; name?: string; kind?: string }

export const SAMPLES: { people: Sample[]; garments: Sample[] } = {
  people: [
    { id: "person-asha", path: "/samples/person-asha.jpg", title: "Asha", name: "Asha (fictional)" },
    { id: "person-dev", path: "/samples/person-dev.jpg", title: "Dev", name: "Dev (fictional)" },
  ],
  garments: [
    { id: "kurta-indigo", path: "/samples/kurta-indigo.jpg", title: "Indigo block-print cotton kurta", kind: "Kurta" },
    { id: "kurti-red", path: "/samples/kurti-red.jpg", title: "Red sleeveless kurti with gold embroidery", kind: "Kurti" },
    { id: "shirt-mustard", path: "/samples/shirt-mustard.jpg", title: "Mustard linen button-down shirt", kind: "Shirt" },
    { id: "jacket-denim", path: "/samples/jacket-denim.jpg", title: "Light-wash cropped denim jacket", kind: "Jacket" },
    { id: "tee-stripe", path: "/samples/tee-stripe.jpg", title: "Navy and white striped cotton t-shirt", kind: "T-shirt" },
    { id: "blazer-olive", path: "/samples/blazer-olive.jpg", title: "Olive unstructured blazer", kind: "Blazer" },
  ],
};

export const samplePerson = (id: string) => SAMPLES.people.find((s) => s.id === id);
export const sampleGarment = (id: string) => SAMPLES.garments.find((s) => s.id === id);
